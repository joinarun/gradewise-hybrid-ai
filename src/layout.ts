import type { Box, DetectedRegion, LayoutDetection, Region, Rubric, RubricQuestion, Submission } from './types'

interface IndexedQuestion {
  question: RubricQuestion
  key: string
  alias?: string
  parent?: string
  ordinal?: string
  targets: Set<string>
  choiceGroup?: string
}

interface LayoutMatch {
  id: string
  region: Region
  readable: boolean
}

interface Candidate extends LayoutMatch {
  index: number
  question: IndexedQuestion
  plottedName?: string
}

function withoutQuestionPrefix(value: string) {
  return value.normalize('NFKC').trim().replace(/^(?:question|q)(?:[\s.:#-]+(?=[\p{L}\p{N}])|(?=[0-9]))/iu, '')
}

function labelTokens(value: string) {
  return value.toLowerCase().match(/[\p{L}\p{M}]+|\p{N}+/gu) ?? []
}

export function questionKey(label: string): string {
  return labelTokens(withoutQuestionPrefix(label)).join(' ')
}

const romanOrdinal = /^(?=[ivxlcdm]+$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/
const isOrdinal = (token: string) => /^[a-z]$/.test(token) || romanOrdinal.test(token)

function stripSection(label: string): string | undefined {
  const text = withoutQuestionPrefix(label)
  const match = /^(?:(?:section|part)\s+)?([a-z]+)\s*[.):]\s*(?=[0-9])(.+)$/i.exec(text)
  return match && isOrdinal(match[1].toLowerCase()) ? questionKey(match[2]) : undefined
}

function visibleOrdinal(anchor: string): string | undefined {
  const match = /^(?:\(\s*([a-z]+)\s*\)|([a-z]+)\s*[.)])$/i.exec(anchor.normalize('NFKC').trim())
  const ordinal = (match?.[1] ?? match?.[2])?.toLowerCase()
  return ordinal && isOrdinal(ordinal) ? ordinal : undefined
}

const continuationNotes = new Set(['', 'cont', 'contd', "cont'd", 'continued', 'continuation', 'continued from previous page', 'continued from the previous page'])

function namedEntry(value: string): string | undefined {
  const text = value.normalize('NFKC').trim()
    .replace(/\s*\(\s*[-+−]?(?:\d*\.)?\d+\s*,\s*[-+−]?(?:\d*\.)?\d+\s*\)\s*$/u, '')
    .replace(/[.,:;]+$/u, '').trim().replace(/[’′]/gu, "'")
  if (text.length > 64 || !/^\p{L}[\p{L}\p{M}\p{N}'&.\-]*(?:\s+[\p{L}\p{M}\p{N}'&.\-]+){0,6}$/u.test(text)) return undefined
  const key = text.toLowerCase().replace(/\s+/g, ' ')
  if (/^(?:(?:the|a|an|and|following|given|provided)\s+)+/.test(key) ||
      /^(?:point|place|city|country|region|area|line|map|graph|chart|diagram|target)s?$/.test(key)) return undefined
  return key
}

const visualContext = /\b(?:map|graph|diagram|chart|grid|plot|coordinate\s+plane)\b/i
const plotAction = /\b(?:mark|plot|locate|label|show|shade|indicate)\s+/gi

function targetNames(prompt: string, instruction = ''): Set<string> {
  const text = prompt.normalize('NFKC').replace(/\s+/g, ' ').trim()
  const sharedInstruction = instruction.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/[.!?:;]+$/, '')
  const targets = new Set<string>()
  const add = (raw: string) => {
    const name = namedEntry(raw.trim().replace(/^\(?[a-z0-9]{1,8}\s*[.)]\s+/i, ''))
    if (name) targets.add(name)
  }
  if (visualContext.test(sharedInstruction) &&
      text.toLowerCase().startsWith(sharedInstruction.toLowerCase()) &&
      /^[.!?:;\s]/.test(text.slice(sharedInstruction.length))) {
    add(text.slice(sharedInstruction.length).replace(/^[.!?:;\s]+/, ''))
  }
  const colon = text.lastIndexOf(':')
  if (colon >= 0 && visualContext.test(text.slice(0, colon))) add(text.slice(colon + 1))
  if (!visualContext.test(text) && !/\bplot\b/i.test(text)) return targets
  for (const match of text.matchAll(plotAction)) {
    const target = text.slice(match.index + match[0].length)
      .replace(/^the\s+/i, '').replace(/^(?:point|vertex|city|place|location|position)\s+(?:of\s+)?/i, '')
      .split(/\s+(?:on|in|onto)\s+(?:[^.!?:;]{0,48}\b)?(?:map|graph|diagram|chart|grid|coordinate\s+plane)\b|[;!?\n:]|\.(?=\s|$)/i)[0]
    add(target)
  }
  return targets
}

function indexQuestions(rubric: Rubric): IndexedQuestion[] {
  const choiceGroups = new Map(rubric.choiceGroups.flatMap(group => group.questionIds.map(id => [id, group] as const)))
  return rubric.questions.map(question => {
    const key = questionKey(question.label)
    const alias = stripSection(question.label)
    const fullTokens = key.split(' ')
    const scopedTokens = alias?.split(' ') ?? fullTokens
    const number = /^\d+$/.test(scopedTokens[0])
    const parent = number ? fullTokens.slice(0, fullTokens.length - scopedTokens.length + 1).join(' ') : undefined
    const ordinal = number && scopedTokens.length === 2 && isOrdinal(scopedTokens[1]) ? scopedTokens[1] : undefined
    const choiceGroup = choiceGroups.get(question.id)
    const targets = question.kind === 'diagram' ? targetNames(question.prompt, choiceGroup?.instruction) : new Set<string>()
    return { question, key, alias, parent, ordinal, targets, choiceGroup: choiceGroup?.id }
  })
}

function shareParent(left: IndexedQuestion, right: IndexedQuestion): boolean {
  return left.question.id !== right.question.id && Boolean(left.choiceGroup && left.parent) &&
    left.choiceGroup === right.choiceGroup && left.parent === right.parent && left.key !== left.parent && right.key !== right.parent &&
    left.question.kind === 'diagram' && right.question.kind === 'diagram'
}

export function validBox(box: Box): boolean {
  return Boolean(box && [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.x >= 0 && box.y >= 0 && box.width >= 0.005 && box.height >= 0.005 &&
    box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001)
}

function boxesConflict(a: Box, b: Box): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 && width * height >= Math.min(a.width * a.height, b.width * b.height) * 0.4
}

function regionIsValid(detection: DetectedRegion): boolean {
  return Boolean(detection && typeof detection.label === 'string' && typeof detection.anchor === 'string' &&
    typeof detection.continuation === 'boolean' && typeof detection.readable === 'boolean' &&
    (detection.sharedVisual === undefined || typeof detection.sharedVisual === 'boolean') && validBox(detection.box))
}

export function validateLayout(value: LayoutDetection, rubric: Rubric, current: Submission, page: number): {
  matches: LayoutMatch[]
  uncertain: boolean
} {
  if (!value || typeof value.uncertain !== 'boolean' || !Array.isArray(value.regions) ||
      value.regions.length > rubric.questions.length * 2) return { matches: [], uncertain: true }

  const questions = indexQuestions(rubric)
  const byLabel = new Map<string, IndexedQuestion[]>()
  for (const question of questions) {
    for (const key of new Set([question.key, question.alias])) {
      if (key) byLabel.set(key, [...(byLabel.get(key) ?? []), question])
    }
  }
  const fromPreviousPage = (id: string) => {
    const mapping = current.mappings[id]
    return page > 1 && !current.excludedPages.includes(page - 1) && mapping?.status === 'mapped' &&
      mapping.regions.some(region => region.page === page - 1)
  }
  const numberedParents = new Set(questions.filter(question => fromPreviousPage(question.question.id)).map(question => question.parent))
  const candidates: Candidate[] = []
  const pendingOrdinals: { ordinal: string; supplied: IndexedQuestion[]; detection: DetectedRegion; index: number }[] = []
  let uncertain = value.uncertain

  const add = (question: IndexedQuestion, detection: DetectedRegion, index: number, plottedName?: string) => {
    candidates.push({ question, id: question.question.id, region: { page, box: detection.box }, readable: detection.readable, index, plottedName })
  }

  for (const [index, detection] of value.regions.entries()) {
    if (!regionIsValid(detection)) {
      uncertain = true
      continue
    }
    const supplied = byLabel.get(questionKey(detection.label)) ?? []
    const anchored = byLabel.get(questionKey(detection.anchor)) ?? []
    if (anchored.length) {
      const [match] = anchored
      if (anchored.length === 1 && supplied.includes(match)) {
        add(match, detection, index)
        if (match.parent) numberedParents.add(match.parent)
      } else uncertain = true
      continue
    }

    const [match] = supplied
    if (supplied.length === 1 && detection.continuation && fromPreviousPage(match.question.id) &&
        continuationNotes.has(detection.anchor.normalize('NFKC').toLowerCase().trim().replace(/\.$/, ''))) {
      add(match, detection, index)
      continue
    }
    if (supplied.length === 1 && detection.sharedVisual === true && !detection.continuation) {
      const siblings = questions.filter(question => shareParent(match, question))
      const name = namedEntry(detection.anchor)
      if (name && siblings.length && match.targets.has(name) && !siblings.some(question => question.targets.has(name))) {
        add(match, detection, index, name)
        continue
      }
    }

    const ordinal = visibleOrdinal(detection.anchor)
    if (ordinal) pendingOrdinals.push({ ordinal, supplied, detection, index })
    else uncertain = true
  }

  for (const { ordinal, supplied, detection, index } of pendingOrdinals) {
    const anchored = questions.filter(question => question.ordinal === ordinal && numberedParents.has(question.parent))
    if (anchored.length === 1 && supplied.includes(anchored[0])) add(anchored[0], detection, index)
    else uncertain = true
  }

  const ambiguousIds = new Set<string>()
  for (const [index, left] of candidates.entries()) {
    for (const right of candidates.slice(index + 1)) {
      const shared = left.plottedName && right.plottedName && left.plottedName !== right.plottedName &&
        shareParent(left.question, right.question)
      if (left.id === right.id || (!shared && boxesConflict(left.region.box, right.region.box))) {
        ambiguousIds.add(left.id)
        ambiguousIds.add(right.id)
      }
    }
  }
  const matches = candidates.filter(match => !ambiguousIds.has(match.id)).sort((a, b) => a.index - b.index)
    .map(({ id, readable, region }) => ({ id, readable, region }))
  return { matches, uncertain: uncertain || ambiguousIds.size > 0 }
}
