import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const help = `Usage: npm run benchmark -- calibration.json [--approval approval.json]

Use anonymized papers and two independently scored sets of marks. Enter an
adjudicated score for every answer. Run hybrid and cloud-only on the same papers,
with the same approved rubric and without teacher edits to the automatic results.

Expected JSON shape (provide at least 3 papers and 30 answers):
{
  "rubricModel": "gemini-4-hydrogen",
  "gradingModel": "gemini-4-hydrogen",
  "teachers": ["reviewer-a", "reviewer-b"],
  "papers": [{
    "id": "paper-a",
    "readable": true,
    "cloudRequests": { "hybrid": 3, "cloudOnly": 12 },
    "answers": [{
      "id": "Q1a", "maxMarks": 4, "teacherMarks": [3, 4],
      "adjudicatedMarks": 3, "hybridMarks": 3, "cloudOnlyMarks": 3
    }]
  }]
}

Use null for an automatic score that requires review or is unavailable. Omit
unselected optional answers. Include confirmed blanks with a score of zero.
Count all cloud layout and grading requests, including failed requests and
retries. Exclude rubric generation. A paper has an automatic total only when
all its included answers have an automatic score. MAE compares paper totals
in percentage points and uses papers scored completely by both systems.

Passing requires at least 90% of readable papers graded automatically, at
least 95% of automatic totals within 3 percentage points, a hybrid MAE no more
than 0.5 percentage points above cloud-only MAE, and at least 30% fewer cloud
requests. The optional approval file is written only when all gates pass.

The report is written to stdout as JSON. Exit codes: 0 passed, 1 failed gates,
2 invalid input or I/O error.
`

const tolerance = 1e-9

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
}

function isMark(value, maxMarks) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maxMarks
}

function isRequestCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function validate(data) {
  requireValue(isRecord(data), 'The benchmark input must be a JSON object.')
  requireValue(isIdentifier(data.rubricModel) && isIdentifier(data.gradingModel), 'Provide rubricModel and gradingModel IDs.')
  requireValue(Array.isArray(data.teachers) && data.teachers.length === 2 && data.teachers.every(isIdentifier) && new Set(data.teachers).size === 2, 'Provide two distinct teacher IDs.')
  requireValue(Array.isArray(data.papers), 'Provide a papers array.')

  const paperIds = new Set()
  for (const [paperIndex, paper] of data.papers.entries()) {
    const paperPath = `papers[${paperIndex}]`
    requireValue(isRecord(paper) && isIdentifier(paper.id) && !paperIds.has(paper.id), `${paperPath} must have a unique ID.`)
    paperIds.add(paper.id)
    requireValue(typeof paper.readable === 'boolean', `${paperPath}.readable must be a boolean.`)
    requireValue(isRecord(paper.cloudRequests) && isRequestCount(paper.cloudRequests.hybrid) && isRequestCount(paper.cloudRequests.cloudOnly), `${paperPath}.cloudRequests requires nonnegative integer counts for hybrid and cloudOnly.`)
    requireValue(Array.isArray(paper.answers) && paper.answers.length > 0, `${paperPath} must include at least one answer.`)

    const answerIds = new Set()
    for (const [answerIndex, answer] of paper.answers.entries()) {
      const answerPath = `${paperPath}.answers[${answerIndex}]`
      requireValue(isRecord(answer) && isIdentifier(answer.id) && !answerIds.has(answer.id), `${answerPath} must have a unique ID within its paper.`)
      answerIds.add(answer.id)
      requireValue(Number.isFinite(answer.maxMarks) && answer.maxMarks > 0, `${answerPath}.maxMarks must be positive.`)
      requireValue(Array.isArray(answer.teacherMarks) && answer.teacherMarks.length === 2 && answer.teacherMarks.every((mark) => isMark(mark, answer.maxMarks)), `${answerPath} must have two teacher marks within its scoring range.`)
      requireValue(isMark(answer.adjudicatedMarks, answer.maxMarks), `${answerPath}.adjudicatedMarks is outside the scoring range.`)
      for (const key of ['hybridMarks', 'cloudOnlyMarks']) {
        requireValue(answer[key] === null || isMark(answer[key], answer.maxMarks), `${answerPath}.${key} must be null or a mark within the scoring range.`)
      }
    }
  }
}

function sum(items) {
  return items.reduce((total, item) => total + item, 0)
}

function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null
}

function automaticError(answers, key, target, maximum) {
  if (answers.some((answer) => answer[key] === null)) return null
  return Math.abs(sum(answers.map((answer) => answer[key])) - target) / maximum * 100
}

function benchmark(data) {
  const papers = data.papers.map((paper) => {
    const maximum = sum(paper.answers.map((answer) => answer.maxMarks))
    requireValue(Number.isFinite(maximum), `Paper ${paper.id} has an unrepresentable total.`)
    const target = sum(paper.answers.map((answer) => answer.adjudicatedMarks))
    return {
      ...paper,
      hybridError: automaticError(paper.answers, 'hybridMarks', target, maximum),
      cloudOnlyError: automaticError(paper.answers, 'cloudOnlyMarks', target, maximum),
    }
  })
  const answers = papers.flatMap((paper) => paper.answers)
  const readable = papers.filter((paper) => paper.readable)
  const automatic = papers.filter((paper) => paper.hybridError !== null)
  const comparable = automatic.filter((paper) => paper.cloudOnlyError !== null)
  const hybridCloudRequests = sum(papers.map((paper) => paper.cloudRequests.hybrid))
  const cloudOnlyCloudRequests = sum(papers.map((paper) => paper.cloudRequests.cloudOnly))
  requireValue(Number.isSafeInteger(hybridCloudRequests) && Number.isSafeInteger(cloudOnlyCloudRequests), 'Total cloud request counts are too large.')

  const hybridMae = ratio(sum(comparable.map((paper) => paper.hybridError)), comparable.length)
  const cloudOnlyMae = ratio(sum(comparable.map((paper) => paper.cloudOnlyError)), comparable.length)
  const metrics = {
    autoReadablePaperRate: ratio(automatic.filter((paper) => paper.readable).length, readable.length),
    autoTotalsWithinThreePointsRate: ratio(automatic.filter((paper) => paper.hybridError <= 3 + tolerance).length, automatic.length),
    hybridMaePercentagePoints: hybridMae,
    cloudOnlyMaePercentagePoints: cloudOnlyMae,
    hybridMaeIncreasePercentagePoints: hybridMae === null || cloudOnlyMae === null ? null : hybridMae - cloudOnlyMae,
    cloudRequestReductionRate: ratio(cloudOnlyCloudRequests - hybridCloudRequests, cloudOnlyCloudRequests),
  }
  const gates = {
    minimumSample: papers.length >= 3 && answers.length >= 30,
    autoReadablePapers: metrics.autoReadablePaperRate !== null && metrics.autoReadablePaperRate >= 0.90 - tolerance,
    automaticTotalAccuracy: metrics.autoTotalsWithinThreePointsRate !== null && metrics.autoTotalsWithinThreePointsRate >= 0.95 - tolerance,
    comparableTotalAccuracy: metrics.hybridMaeIncreasePercentagePoints !== null && metrics.hybridMaeIncreasePercentagePoints <= 0.5 + tolerance,
    cloudRequestReduction: metrics.cloudRequestReductionRate !== null && metrics.cloudRequestReductionRate >= 0.30 - tolerance,
  }
  return {
    approved: Object.values(gates).every(Boolean),
    paperCount: papers.length,
    answerCount: answers.length,
    readablePaperCount: readable.length,
    automaticPaperCount: automatic.length,
    comparablePaperCount: comparable.length,
    teacherDisagreementCount: answers.filter((answer) => answer.teacherMarks[0] !== answer.teacherMarks[1]).length,
    cloudRequests: { hybrid: hybridCloudRequests, cloudOnly: cloudOnlyCloudRequests },
    metrics,
    gates,
  }
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(help)
    return
  }
  requireValue(args.length === 1 || (args.length === 3 && args[1] === '--approval'), 'Run with --help to see the expected arguments and JSON format.')
  const [inputPath, , approvalPath] = args
  requireValue(!approvalPath || resolve(inputPath) !== resolve(approvalPath), 'Use a separate path for the approval file.')
  const input = await readFile(inputPath)
  const data = JSON.parse(input.toString('utf8'))
  validate(data)
  const report = benchmark(data)
  if (report.approved && approvalPath) {
    const approval = {
      schemaVersion: 1,
      approved: true,
      key: createHash('sha256').update(input).digest('hex'),
      rubricModel: data.rubricModel,
      gradingModel: data.gradingModel,
      paperCount: report.paperCount,
      answerCount: report.answerCount,
      metrics: report.metrics,
    }
    await writeFile(approvalPath, `${JSON.stringify(approval, null, 2)}\n`)
  }
  console.log(JSON.stringify(report, null, 2))
  if (!report.approved) process.exitCode = 1
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
