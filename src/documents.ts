import type { PDFDocumentProxy } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import type { PDFPage, PDFFont, RGB } from 'pdf-lib'
import type { Box, ImageInput, InputDocument, Region } from './types'

export const MAX_STUDENT_BYTES = 30 * 1024 * 1024
export const MAX_STUDENT_PAGES = 30
const MAX_EXAM_BYTES = 12 * 1024 * 1024
const MAX_RENDER_EDGE = 2200
const FULL_PAGE: Box = { x: 0, y: 0, width: 1, height: 1 }
const DOC_MIME = 'application/msword'
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const WORD_COMPOUND_HEADER = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

const pdfResources = import.meta.glob<string>(
  '../node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm}',
  { eager: true, import: 'default', query: '?url&no-inline' },
)
const resourceUrls = new Map(Object.entries(pdfResources).map(([path, url]) => [path.split('/').at(-1), url]))

class BrowserPdfResources {
  async fetch({ filename }: { filename: string }) {
    const url = resourceUrls.get(filename)
    if (!url) throw new Error('A PDF rendering resource is unavailable.')
    const response = await fetch(url)
    if (!response.ok) throw new Error('A PDF rendering resource could not be loaded.')
    return new Uint8Array(await response.arrayBuffer())
  }
}

async function loadPdf(blob: Blob): Promise<{ pdf: PDFDocumentProxy; close: () => Promise<void> }> {
  const header = new TextDecoder().decode(await blob.slice(0, 1024).arrayBuffer())
  if (!/%PDF-\d\.\d/.test(header)) throw new Error('Select a valid PDF file.')

  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  const task = getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    stopAtErrors: true,
    enableXfa: false,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWorkerFetch: false,
    BinaryDataFactory: BrowserPdfResources,
  })
  try {
    const pdf = await task.promise
    if (await pdf.getPermissions() !== null) throw new Error('PasswordException')
    if (pdf.numPages < 1) throw new Error('EmptyPDF')
    return { pdf, close: () => task.destroy() }
  } catch (error) {
    await task.destroy().catch(() => undefined)
    if (error instanceof Error && (error.name === 'PasswordException' || error.message === 'PasswordException')) {
      throw new Error('Use an unlocked copy of the PDF.')
    }
    throw new Error('The PDF could not be opened. Check that the file is complete and can be opened in a PDF viewer.', { cause: error })
  }
}

function isDocx(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.byteLength < 22 || data.getUint32(0, true) !== 0x04034b50) return false
  const earliestFooter = Math.max(0, data.byteLength - 22 - 65535)
  let footer = data.byteLength - 22
  while (footer >= earliestFooter) {
    if (data.getUint32(footer, true) === 0x06054b50 && footer + 22 + data.getUint16(footer + 20, true) === data.byteLength) break
    footer -= 1
  }
  if (footer < earliestFooter) return false
  const directorySize = data.getUint32(footer + 12, true)
  let offset = data.getUint32(footer + 16, true)
  const directoryEnd = offset + directorySize
  if (directoryEnd > footer) return false

  const expected = new Set(['[Content_Types].xml', 'word/document.xml'])
  const decoder = new TextDecoder()
  while (offset + 46 <= directoryEnd) {
    if (data.getUint32(offset, true) !== 0x02014b50) return false
    const flags = data.getUint16(offset + 8, true)
    const nameLength = data.getUint16(offset + 28, true)
    const extraLength = data.getUint16(offset + 30, true)
    const commentLength = data.getUint16(offset + 32, true)
    const nameStart = offset + 46
    offset = nameStart + nameLength + extraLength + commentLength
    if (offset > directoryEnd || (flags & 1) !== 0) return false
    expected.delete(decoder.decode(bytes.subarray(nameStart, nameStart + nameLength)))
  }
  return offset === directoryEnd && expected.size === 0
}

async function validateExamFile(file: File): Promise<InputDocument> {
  const extension = file.name.toLowerCase().split('.').at(-1)
  if (extension === 'pdf') {
    const { close } = await loadPdf(file)
    await close()
    return { name: file.name, mimeType: 'application/pdf', blob: file.slice(0, file.size, 'application/pdf') }
  }
  if (extension === 'doc' || extension === 'docx') {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const isWordFile = extension === 'docx'
      ? isDocx(bytes)
      : WORD_COMPOUND_HEADER.every((byte, index) => bytes[index] === byte)
        && new TextDecoder('utf-16le').decode(bytes).includes('WordDocument\0')
    if (!isWordFile) throw new Error('Select a valid, unlocked Word document.')
    const mimeType = extension === 'docx' ? DOCX_MIME : DOC_MIME
    return { name: file.name, mimeType, blob: file.slice(0, file.size, mimeType) }
  }
  throw new Error('Choose a PDF or a Word document (.doc or .docx).')
}

export async function validateExamDocuments(question: File, model: File): Promise<[InputDocument, InputDocument]> {
  if (question.size === 0 || model.size === 0) throw new Error('Both exam documents must contain data.')
  if (question.size + model.size > MAX_EXAM_BYTES) throw new Error('The two exam documents must total 12 MiB or less.')

  const questionDocument = await validateExamFile(question).catch((error: Error) => {
    throw new Error(`Question paper: ${error.message}`, { cause: error })
  })
  const modelDocument = await validateExamFile(model).catch((error: Error) => {
    throw new Error(`Model answer: ${error.message}`, { cause: error })
  })
  return [questionDocument, modelDocument]
}

export interface AnswerPaper {
  pageCount: number
  renderPage(page: number, masks?: Region[]): Promise<ImageInput>
  renderRegion(region: Region, masks?: Region[]): Promise<ImageInput>
  close(): Promise<void>
}

function normalizedBox(box: Box): Box {
  const { x, y, width, height } = box
  const tolerance = 1e-6
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
    || x + width > 1 + tolerance || y + height > 1 + tolerance || x >= 1 || y >= 1) {
    throw new Error('The selected area is outside the PDF page.')
  }
  return { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) }
}

function canvasBlob(canvas: HTMLCanvasElement, mimeType: ImageInput['mimeType']): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob && blob.type === mimeType) resolve(blob)
      else reject(new Error('The browser could not create a PDF page image.'))
    }, mimeType, 0.92)
  })
}

async function renderPdfRegion(pdf: PDFDocumentProxy, region: Region, masks: Region[]): Promise<ImageInput> {
  if (!Number.isInteger(region.page) || region.page < 1 || region.page > pdf.numPages) throw new Error('This PDF page does not exist.')
  const box = normalizedBox(region.box)
  const pageMasks = masks.filter((mask) => mask.page === region.page).map((mask) => normalizedBox(mask.box))
  const page = await pdf.getPage(region.page)
  const natural = page.getViewport({ scale: 1 })
  const longestCropEdge = Math.max(natural.width * box.width, natural.height * box.height)
  if (!Number.isFinite(longestCropEdge) || longestCropEdge <= 0) {
    page.cleanup()
    throw new Error('This PDF page has invalid dimensions.')
  }
  const scale = Math.min(3, MAX_RENDER_EDGE / longestCropEdge)
  const viewport = page.getViewport({ scale })
  const left = viewport.width * box.x
  const top = viewport.height * box.y
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(viewport.width * box.width))
  canvas.height = Math.max(1, Math.ceil(viewport.height * box.height))

  try {
    await page.render({ canvas, viewport, transform: [1, 0, 0, 1, -left, -top], background: '#ffffff' }).promise
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser could not open the PDF canvas.')

    // Masks use the untrimmed page's displayed coordinates. The clipped image
    // is composited only after rendering, so the hidden text never enters AI input.
    context.fillStyle = '#ffffff'
    for (const mask of pageMasks) {
      const x = Math.floor(mask.x * viewport.width - left) - 2
      const y = Math.floor(mask.y * viewport.height - top) - 2
      const right = Math.ceil((mask.x + mask.width) * viewport.width - left) + 2
      const bottom = Math.ceil((mask.y + mask.height) * viewport.height - top) + 2
      context.fillRect(x, y, right - x, bottom - y)
    }

    return { page: region.page, mimeType: 'image/jpeg', blob: await canvasBlob(canvas, 'image/jpeg') }
  } finally {
    canvas.width = 0
    canvas.height = 0
    page.cleanup()
  }
}

export async function openAnswerPaper(blob: Blob): Promise<AnswerPaper> {
  if (!blob.size || blob.size > MAX_STUDENT_BYTES) throw new Error('Choose a student PDF of 30 MiB or less.')
  const { pdf, close } = await loadPdf(blob)
  if (pdf.numPages > MAX_STUDENT_PAGES) {
    await close()
    throw new Error(`The student PDF can contain up to ${MAX_STUDENT_PAGES} pages.`)
  }

  let closing: Promise<void> | undefined
  function render(region: Region, masks: Region[] = []) {
    if (closing) return Promise.reject(new Error('This PDF has been closed.'))
    return renderPdfRegion(pdf, region, masks)
  }

  return {
    pageCount: pdf.numPages,
    renderPage: (page, masks) => render({ page, box: FULL_PAGE }, masks),
    renderRegion: render,
    close: () => closing ??= close(),
  }
}

export interface CorrectedReport {
  examTitle: string
  studentReference: string
  totalMarks: number
  maxMarks: number
  questions: Array<{
    label: string
    marks: number
    maxMarks: number
    comment: string
    pages: number[]
    criteria: Array<{ description: string; marks: number; maxMarks: number; feedback: string }>
  }>
  strengths: string[]
  improvements: string[]
}

const INK = rgb(0.10, 0.20, 0.21)
const MUTED = rgb(0.29, 0.38, 0.39)
const ACCENT = rgb(0.03, 0.34, 0.31)
const RAIL = rgb(0.93, 0.97, 0.96)
const RULE = rgb(0.80, 0.87, 0.85)
const MARK_FORMAT = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })

function marks(earned: number, maximum: number) {
  return `${MARK_FORMAT.format(earned)} / ${MARK_FORMAT.format(maximum)}`
}

type TextStyle = { size: number; bold?: boolean; color?: RGB }

class PdfReportText {
  private readonly glyphs: Map<PDFFont, Set<number>>
  private readonly canvas = document.createElement('canvas')

  constructor(private readonly pdf: PDFDocument, private readonly regular: PDFFont, private readonly bold: PDFFont) {
    this.glyphs = new Map([regular, bold].map((font) => [font, new Set(font.getCharacterSet())]))
  }

  private fontFor(style: TextStyle) {
    return style.bold ? this.bold : this.regular
  }

  private isEmbeddable(text: string, font: PDFFont) {
    const glyphs = this.glyphs.get(font)!
    return [...text].every((character) => glyphs.has(character.codePointAt(0)!))
  }

  private canvasContext(style: TextStyle) {
    const context = this.canvas.getContext('2d')
    if (!context) throw new Error('The browser could not draw report text.')
    context.font = `${style.bold ? '700' : '400'} ${style.size}px Arial, sans-serif`
    return context
  }

  private width(text: string, style: TextStyle) {
    const font = this.fontFor(style)
    return this.isEmbeddable(text, font) ? font.widthOfTextAtSize(text, style.size) : this.canvasContext(style).measureText(text).width
  }

  wrap(text: string, maxWidth: number, style: TextStyle): string[] {
    const lines: string[] = []
    for (const paragraph of text.split(/\r?\n/)) {
      let line = ''
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const joined = line ? `${line} ${word}` : word
        if (this.width(joined, style) <= maxWidth) {
          line = joined
          continue
        }
        if (line) lines.push(line)
        line = ''
        for (const character of word) {
          if (line && this.width(`${line}${character}`, style) > maxWidth) {
            lines.push(line)
            line = ''
          }
          line += character
        }
      }
      lines.push(line)
    }
    return lines
  }

  async draw(page: PDFPage, text: string, x: number, y: number, style: TextStyle, angle = 0) {
    if (!text) return
    const color = style.color ?? INK
    const font = this.fontFor(style)
    const rotate = degrees(angle)
    if (this.isEmbeddable(text, font)) {
      page.drawText(text, { x, y, size: style.size, font, color, rotate })
      return
    }

    // PDF standard fonts have limited glyph coverage. The browser's font
    // fallback preserves readable feedback for scripts outside that coverage.
    const scale = 3
    const width = Math.ceil(this.width(text, style)) + 4
    const height = Math.ceil(style.size * 1.8)
    const baseline = style.size * 1.2
    this.canvas.width = width * scale
    this.canvas.height = height * scale
    try {
      const context = this.canvasContext(style)
      context.scale(scale, scale)
      context.fillStyle = `rgb(${Math.round(color.red * 255)}, ${Math.round(color.green * 255)}, ${Math.round(color.blue * 255)})`
      context.fillText(text, 1, baseline)
      const png = await canvasBlob(this.canvas, 'image/png')
      const image = await this.pdf.embedPng(await png.arrayBuffer())
      const belowBaseline = height - baseline
      const radians = angle * Math.PI / 180
      page.drawImage(image, { x: x + belowBaseline * Math.sin(radians), y: y - belowBaseline * Math.cos(radians), width, height, rotate })
    } finally {
      this.canvas.width = 0
      this.canvas.height = 0
    }
  }
}

function displayedPage(page: PDFPage) {
  const crop = page.getCropBox()
  const angle = ((page.getRotation().angle % 360) + 360) % 360
  const portraitCoordinates = angle === 0 || angle === 180
  const width = portraitCoordinates ? crop.width : crop.height
  const height = portraitCoordinates ? crop.height : crop.width

  function point(u: number, v: number) {
    switch (angle) {
      case 90: return { x: crop.x + crop.width - v, y: crop.y + u }
      case 180: return { x: crop.x + crop.width - u, y: crop.y + crop.height - v }
      case 270: return { x: crop.x + v, y: crop.y + crop.height - u }
      default: return { x: crop.x + u, y: crop.y + v }
    }
  }

  function extend(railWidth: number) {
    const topLeft = point(0, height)
    const bottomRight = point(width + railWidth, 0)
    const left = Math.min(topLeft.x, bottomRight.x)
    const bottom = Math.min(topLeft.y, bottomRight.y)
    const right = Math.max(topLeft.x, bottomRight.x)
    const top = Math.max(topLeft.y, bottomRight.y)
    const media = page.getMediaBox()
    const mediaLeft = Math.min(left, media.x)
    const mediaBottom = Math.min(bottom, media.y)
    page.setMediaBox(mediaLeft, mediaBottom, Math.max(right, media.x + media.width) - mediaLeft, Math.max(top, media.y + media.height) - mediaBottom)
    page.setCropBox(left, bottom, right - left, top - bottom)
  }

  return { angle, width, height, point, extend }
}

async function annotatePage(page: PDFPage, text: PdfReportText, questions: CorrectedReport['questions']) {
  const displayed = displayedPage(page)
  const { angle, width, height, point } = displayed
  const railWidth = 145
  displayed.extend(railWidth)
  page.drawRectangle({ ...point(width, 0), width: railWidth, height, rotate: degrees(angle), color: RAIL })
  page.drawLine({ start: point(width, 0), end: point(width, height), thickness: 0.8, color: RULE })

  const textLeft = width + 14
  async function write(value: string, line: number, style: TextStyle) {
    const { x, y } = point(textLeft, line)
    await text.draw(page, value, x, y, style, angle)
  }

  await write('Marks on this page', height - 25, { size: 11, bold: true, color: ACCENT })
  let y = height - 49
  for (const question of questions) {
    if (y < 56) {
      await write('See feedback appendix', y, { size: 9, color: MUTED })
      return
    }
    const labelStyle = { size: 10, bold: true, color: INK }
    const labelLines = text.wrap(question.label, railWidth - 28, labelStyle).slice(0, 2)
    for (const line of labelLines) {
      await write(line, y, labelStyle)
      y -= 13
    }
    await write(marks(question.marks, question.maxMarks), y, { size: 12, bold: true, color: ACCENT })
    y -= 24
  }
  await write('See feedback appendix', y, { size: 9, color: MUTED })
}

async function appendFeedback(pdf: PDFDocument, text: PdfReportText, report: CorrectedReport) {
  const width = 595.28
  const height = 841.89
  const margin = 48
  const body: TextStyle = { size: 11 }
  let page = pdf.addPage([width, height])
  let y = height - margin

  async function paragraph(value: string, style = body, options = { before: 0, after: 0 }) {
    y -= options.before
    for (const line of text.wrap(value, width - 2 * margin, style)) {
      if (y < margin + style.size) {
        page = pdf.addPage([width, height])
        y = height - margin
      }
      await text.draw(page, line, margin, y, style)
      y -= style.size * 1.42
    }
    y -= options.after
  }

  await paragraph('CORRECTED ANSWER PAPER', { size: 10, bold: true, color: ACCENT }, { before: 0, after: 12 })
  await paragraph(report.examTitle, { size: 23, bold: true }, { before: 0, after: 6 })
  await paragraph(`Student reference: ${report.studentReference}`, { size: 11, color: MUTED })
  await paragraph(`Total marks: ${marks(report.totalMarks, report.maxMarks)}`, { size: 17, bold: true, color: ACCENT }, { before: 10, after: 14 })

  const feedbackHeading = { size: 13, bold: true, color: ACCENT }
  for (const [label, entries] of [['Strengths', report.strengths], ['Areas to improve', report.improvements]] as const) {
    if (!entries.length) continue
    await paragraph(label, feedbackHeading, { before: 6, after: 4 })
    for (const entry of entries) await paragraph(`• ${entry}`, body, { before: 0, after: 3 })
  }

  for (const question of report.questions) {
    if (y < margin + 65) {
      page = pdf.addPage([width, height])
      y = height - margin
    }
    await paragraph(`${question.label}   ${marks(question.marks, question.maxMarks)}`, feedbackHeading, { before: 14, after: 3 })
    if (question.pages.length) {
      const references = [...new Set(question.pages)].sort((a, b) => a - b)
      await paragraph(`Scan ${references.length === 1 ? 'page' : 'pages'} ${references.join(', ')}`, { size: 10, color: MUTED }, { before: 0, after: 4 })
    }
    if (question.comment) await paragraph(question.comment, body, { before: 0, after: 4 })
    for (const criterion of question.criteria) {
      await paragraph(`${criterion.description}   ${marks(criterion.marks, criterion.maxMarks)}`, { size: 10, bold: true }, { before: 3, after: 0 })
      if (criterion.feedback) await paragraph(criterion.feedback, body, { before: 0, after: 2 })
    }
  }
}

export async function exportCorrectedPdf(source: Blob, report: CorrectedReport): Promise<Blob> {
  const pdf = await PDFDocument.load(await source.arrayBuffer())
  pdf.setTitle(`${report.examTitle} — Corrected answer paper`)
  const text = new PdfReportText(pdf, await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold))
  for (const [index, page] of pdf.getPages().entries()) {
    const questions = report.questions.filter((question) => question.pages.includes(index + 1))
    await annotatePage(page, text, questions)
  }
  await appendFeedback(pdf, text, report)
  const bytes = await pdf.save()
  return new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
}
