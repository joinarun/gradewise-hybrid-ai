import { describe, expect, it } from 'vitest'
import { questionKey, validateLayout } from './layout'
import type { Box, DetectedRegion, Rubric, RubricQuestion, Submission } from './types'

const left = { x: 0.04, y: 0.10, width: 0.43, height: 0.15 }
const middle = { x: 0.04, y: 0.30, width: 0.43, height: 0.15 }
const right = { x: 0.53, y: 0.10, width: 0.43, height: 0.21 }
const chart = { x: 0.08, y: 0.50, width: 0.82, height: 0.40 }

const question = (id: string, label: string, kind: RubricQuestion['kind'] = 'prose', prompt = 'Write your answer.'): RubricQuestion => ({
  id, label, kind, prompt, modelAnswer: 'Sample', maxMarks: 1, criteria: [{ id: `${id}-c1`, description: 'Answer', maxMarks: 1 }],
})
const detection = (label: string, anchor: string, box: Box, extra?: Partial<DetectedRegion>): DetectedRegion => ({
  label, anchor, box, continuation: false, readable: true, ...extra,
})
const rubric = (questions: RubricQuestion[], choiceGroups: Rubric['choiceGroups'] = []): Rubric => ({
  versionId: 'synthetic-rubric', createdAt: 0, questions, choiceGroups,
})
const submission = (overrides?: Partial<Submission>): Submission => ({
  id: 'synthetic-paper', examId: 'exam', studentReference: 'DEMO', createdAt: 0, updatedAt: 0,
  paper: { name: 'synthetic.pdf', mimeType: 'application/pdf', path: 'synthetic', size: 1 },
  rubricVersionId: 'synthetic-rubric', pageCount: 6, status: 'ready', mappings: {}, results: {},
  completedPages: [], layoutReviewPages: [], masks: [], excludedPages: [], ...overrides,
})
const layouts = (regions: DetectedRegion[], approved: Rubric, page = 1, current = submission()) =>
  validateLayout({ uncertain: false, regions }, approved, current, page)
const group = (questionIds: string[]) => ({ id: 'alternatives', questionIds, requiredCount: 2, instruction: 'Mark any two places.' })
const mapQuestion = (id: string, label: string, place: string) =>
  question(id, label, 'diagram', `Mark the following Place on the Outline Map of India: ${label.slice(label.lastIndexOf('(') + 1, label.lastIndexOf(')'))}) ${place}`)

const mumbai = mapQuestion('mumbai', 'VII. 35 (i)', 'Mumbai')
const delhi = mapQuestion('delhi', 'VII. 35 (vii)', 'New Delhi')

it('keeps printed section identity and numeric token boundaries in canonical keys', () => {
  expect(questionKey(' Ｑ1 (a) ')).toBe(questionKey('Question 1(a)'))
  expect(questionKey('I. 1')).not.toBe(questionKey('II. 1'))
  expect(questionKey('I. 1')).not.toBe(questionKey('1'))
  expect(questionKey('1(1)')).not.toBe(questionKey('11'))
})

describe('handwritten answer identifiers', () => {
  it('matches dense multi-section work using literal unique numbers and subparts', () => {
    const approved = rubric([
      question('one', 'I. 1'), question('two', 'I. 2'), question('nine', 'II. 9'), question('ten', 'II. 10'),
      question('twenty', 'B. 20'), question('thirtyFive', 'VII. 35 (vii)'),
    ])
    const result = layouts([
      detection('I. 1', '1.', left), detection('I. 2', 'Q2)', middle), detection('II. 9', '9', right),
      detection('10', 'II. 10', { ...right, y: 0.38 }), detection('B. 20', '20', { ...left, y: 0.58 }),
      detection('VII. 35 (vii)', '35(vii)', { ...right, y: 0.65 }, { readable: false }),
    ], approved, 3)
    expect(result.uncertain).toBe(false)
    expect(result.matches.map(({ id, readable, region }) => [id, readable, region.page])).toEqual([
      ['one', true, 3], ['two', true, 3], ['nine', true, 3], ['ten', true, 3], ['twenty', true, 3], ['thirtyFive', false, 3],
    ])
  })

  it('requires visible section identity for a restarted number and rejects mismatched anchors', () => {
    const approved = rubric([
      question('partOne', 'I. 1'), question('partTwo', 'II. 1'), question('ten', 'II. 10'), question('text', 'Group. 14'),
    ])
    const result = layouts([
      detection('I. 1', '1', left), detection('1', 'II. 1', middle), detection('II. 10', '10', right),
      detection('I. 1', 'II. 1', { ...left, y: 0.65 }), detection('Group. 14', '14', { ...right, y: 0.65 }),
    ], approved)
    expect(result.uncertain).toBe(true)
    expect(result.matches.map(match => match.id)).toEqual(['partTwo', 'ten'])
  })

  it('requires a numbered parent for an ordinal-only anchor', () => {
    const approved = rubric([question('q35a', 'VII. 35 (i)'), question('q35g', 'VII. 35 (vii)'), question('q36g', 'VII. 36 (vii)')])
    const ordinal = detection('VII. 35 (vii)', ' ( vii ) ', left)
    expect(layouts([ordinal], approved)).toEqual({ matches: [], uncertain: true })
    expect(layouts([ordinal, detection('VII. 35 (i)', '35(i)', right)], approved)).toMatchObject({
      matches: [{ id: 'q35g' }, { id: 'q35a' }], uncertain: false,
    })
  })

  it('requires adjacent included prior evidence for continuation and rejects an explicit contradiction', () => {
    const approved = rubric([question('one', 'I. 1'), question('nine', 'II. 9')])
    const previous = submission({ mappings: { one: { status: 'mapped', regions: [{ page: 2, box: left }] } } })
    const carried = detection('I. 1', '', middle, { continuation: true })
    expect(layouts([carried], approved, 3, previous)).toMatchObject({ matches: [{ id: 'one' }], uncertain: false })
    expect(layouts([carried], approved, 4, previous)).toEqual({ matches: [], uncertain: true })
    expect(layouts([carried], approved, 3, { ...previous, excludedPages: [2] })).toEqual({ matches: [], uncertain: true })
    expect(layouts([
      { ...carried, anchor: 'II. 9' }, detection('II. 9', '9', right),
    ], approved, 3, previous)).toMatchObject({ matches: [{ id: 'nine' }], uncertain: true })
  })

  it('retains an unrelated matching region when other valid labels overlap', () => {
    const approved = rubric([question('one', 'I. 1'), question('two', 'I. 2'), question('nine', 'II. 9')])
    const result = layouts([
      detection('I. 1', '1', left), detection('I. 2', '2', left), detection('II. 9', '9', right),
    ], approved)
    expect(result).toMatchObject({ matches: [{ id: 'nine' }], uncertain: true })
  })
})

describe('shared plotted evidence', () => {
  const alternate = mapQuestion('chennai', 'VII. 35 (ii)', 'Chennai')
  const ordinary = question('one', 'I. 1')
  const approved = rubric([mumbai, delhi, alternate, ordinary], [group(['mumbai', 'delhi', 'chennai'])])
  const plotMumbai = detection(mumbai.label, 'Mumbai', chart, { sharedVisual: true })
  const plotDelhi = detection(delhi.label, 'New Delhi', chart, { sharedVisual: true })

  it('allows one map box to substantiate distinct identified alternatives', () => {
    const result = layouts([detection(ordinary.label, '1', left), plotMumbai, plotDelhi], approved, 6)
    expect(result).toEqual({
      matches: [
        { id: 'one', region: { page: 6, box: left }, readable: true },
        { id: 'mumbai', region: { page: 6, box: chart }, readable: true },
        { id: 'delhi', region: { page: 6, box: chart }, readable: true },
      ], uncertain: false,
    })
  })

  it('reads the plotted target after the generated rubric repeats the shared map instruction', () => {
    const instruction = 'Mark any 2 on one supplied map. One mark per correctly plotted point.'
    const sameMap = rubric([
      question('alpha', 'III. 12 (i)', 'diagram', instruction + ' Alpha City'),
      question('beta', 'III. 12 (ii)', 'diagram', instruction + ' Beta Port'),
      question('cedar', 'III. 12 (iii)', 'diagram', instruction + ' Cedar Town'),
    ], [{ ...group(['alpha', 'beta', 'cedar']), instruction }])
    const result = layouts([
      detection('III. 12 (i)', 'Alpha City', chart, { sharedVisual: true }),
      detection('III. 12 (ii)', 'Beta Port', chart, { sharedVisual: true }),
    ], sameMap)
    expect(result).toMatchObject({ matches: [{ id: 'alpha' }, { id: 'beta' }], uncertain: false })
  })

  it('requires independent visible names and rejects map headers as answers', () => {
    const result = layouts([plotMumbai, { ...plotDelhi, anchor: 'India' }], approved)
    expect(result).toMatchObject({ matches: [{ id: 'mumbai' }], uncertain: true })
    expect(layouts([plotMumbai, { ...plotDelhi, anchor: 'VII. 35 (i)' }], approved)).toMatchObject({
      matches: [{ id: 'mumbai' }], uncertain: true,
    })
    const overlappingAnchors = [
      { ...plotMumbai, anchor: '35(i)' }, { ...plotDelhi, anchor: '35(vii)' }, detection(ordinary.label, '1', left),
    ]
    expect(layouts(overlappingAnchors, approved)).toMatchObject({ matches: [{ id: 'one' }], uncertain: true })
  })

  it('rejects arbitrary shared claims and duplicated source targets', () => {
    const sameName = { ...delhi, prompt: 'On the outline map of India, mark Mumbai.' }
    const duplicated = rubric([mumbai, sameName, alternate], [group(['mumbai', 'delhi', 'chennai'])])
    expect(layouts([plotMumbai, { ...plotDelhi, anchor: 'Mumbai' }], duplicated)).toEqual({ matches: [], uncertain: true })
    expect(layouts([plotMumbai, { ...plotDelhi, sharedVisual: false }], approved)).toMatchObject({
      matches: [{ id: 'mumbai' }], uncertain: true,
    })
    expect(layouts([plotMumbai, plotDelhi], rubric([mumbai, delhi, alternate]))).toEqual({ matches: [], uncertain: true })
    const differentParent = { ...delhi, label: 'IX. 37 (vii)' }
    expect(layouts([plotMumbai, { ...plotDelhi, label: differentParent.label }],
      rubric([mumbai, differentParent, alternate], [group(['mumbai', 'delhi', 'chennai'])]),
    )).toMatchObject({ matches: [{ id: 'mumbai' }], uncertain: true })
  })

  it('identifies a student-plotted point by its name while leaving its coordinates to grading', () => {
    const p = question('p', 'A. 7 (a)', 'diagram', 'Plot point P (2, -4) on the coordinate grid.')
    const q = question('q', 'A. 7 (b)', 'diagram', 'Mark the point Q (0, 3) on the grid.')
    const approved = rubric([p, q], [{ ...group(['p', 'q']), requiredCount: 1 }])
    expect(layouts([
      detection(p.label, 'P (2, 4)', chart, { sharedVisual: true }),
      detection(q.label, 'Q', chart, { sharedVisual: true }),
    ], approved)).toMatchObject({ matches: [{ id: 'p' }, { id: 'q' }], uncertain: false })
  })
})
