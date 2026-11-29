import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { questionMarks, validBox } from './grading'
import type { AnswerMapping, ChoiceGroup, Rubric, RubricQuestion, Submission } from './types'

export function availablePage(submission: Submission, page: number) {
  return Number.isInteger(page) && page >= 1 && page <= submission.pageCount && !submission.excludedPages.includes(page)
}

export function matchedPages(submission: Submission, mapping?: AnswerMapping) {
  if (mapping?.status !== 'mapped' || !mapping.regions.length ||
    mapping.regions.some(region => !availablePage(submission, region.page) || !validBox(region.box))) return []
  return [...new Set(mapping.regions.map(region => region.page))].sort((a, b) => a - b)
}

export function paperReview(rubric: Rubric, submission: Submission, included: string[]) {
  const flaggedPages = [...new Set(submission.layoutReviewPages ?? [])].filter(page => availablePage(submission, page)).sort((a, b) => a - b)
  const unscannedPages = Array.from({ length: submission.pageCount }, (_, index) => index + 1)
    .filter(page => availablePage(submission, page) && !submission.completedPages.includes(page))
  const needsMatch: RubricQuestion[] = []
  const needsMarks: { question: RubricQuestion; pages: number[] }[] = []
  for (const question of rubric.questions) {
    const mapping = submission.mappings[question.id]
    if (submission.results[question.id] || mapping?.status === 'excluded') continue
    const pages = matchedPages(submission, mapping)
    if (pages.length) needsMarks.push({ question, pages })
    else if (included.includes(question.id)) needsMatch.push(question)
  }
  return { flaggedPages, unscannedPages, needsMatch, needsMarks }
}

export function ReviewQueue({ review, choicePending, onPage, onQuestion }: {
  review: ReturnType<typeof paperReview>
  choicePending: boolean
  onPage: (page: number) => void
  onQuestion: (question: RubricQuestion) => void
}) {
  const { flaggedPages, unscannedPages, needsMatch, needsMarks } = review
  const nextStep = flaggedPages.length ? 'Retry flagged pages to find answer matches, or check the matches yourself.'
    : unscannedPages.length ? 'Evaluate the paper to find answers on the remaining scan pages.'
    : needsMatch.length ? 'Open each unmatched question and select its answer region or confirm it was left blank.'
    : needsMarks.length ? 'Evaluate the remaining matched answers, or open an answer to enter marks yourself.'
    : 'Choose which answers to count according to the rubric.'
  const items = [
    ...flaggedPages.map(page => <li key={'page-' + page}>
      <div><strong>Page {page}</strong><span>Check answer matches</span></div>
      <button className="button secondary compact" onClick={() => onPage(page)} aria-label={'Review page ' + page}>Review page <ArrowRight size={14} /></button>
    </li>),
    ...needsMatch.map(question => <li key={'match-' + question.id}>
      <div><strong>Question {question.label}</strong><span>Needs an answer match</span></div>
      <button className="button secondary compact" onClick={() => onQuestion(question)} aria-label={'Match answer for question ' + question.label}>Match answer <ArrowRight size={14} /></button>
    </li>),
    ...needsMarks.map(({ question, pages }) => <li key={'marks-' + question.id}>
      <div><strong>Question {question.label}</strong><span>Matched on {pages.length === 1 ? 'page ' : 'pages '}{pages.join(', ')} · Needs marks</span></div>
      <button className="button secondary compact" onClick={() => onQuestion(question)} aria-label={'Review answer for question ' + question.label}>Review answer <ArrowRight size={14} /></button>
    </li>),
  ]
  const visibleItems = items.slice(0, 4)
  const moreItems = items.slice(visibleItems.length)
  return <section className="panel padded review-panel" aria-labelledby="review-heading">
    <h2 id="review-heading">Review queue</h2>
    <p className="muted">{nextStep}</p>
    {choicePending && !unscannedPages.length && items.length > 0 &&
      <p className="muted">Save the required question choices below to finish this paper.</p>}
    {visibleItems.length > 0 && <ul className="review-items">{visibleItems}</ul>}
    {moreItems.length > 0 && <details className="review-more">
      <summary>Show {moreItems.length} more review {moreItems.length === 1 ? 'item' : 'items'}</summary>
      <ul className="review-items">{moreItems}</ul>
    </details>}
  </section>
}

export function QuestionChoices({ rubric, submission, busy, collapsed, onSave }: {
  rubric: Rubric
  submission: Submission
  busy: boolean
  collapsed: boolean
  onSave: (group: ChoiceGroup, selected: Set<string>) => void
}) {
  const fields = <div className="review-choices">{rubric.choiceGroups.map(group => {
    const questions = rubric.questions.filter(question => group.questionIds.includes(question.id))
    const saved = questions.filter(question => submission.mappings[question.id]?.status !== 'excluded').map(question => question.id)
    return <ChoiceSelection key={JSON.stringify([group.id, ...saved])} group={group} questions={questions} saved={saved}
      submission={submission} busy={busy} onSave={selected => onSave(group, selected)} />
  })}</div>
  if (collapsed) return <details className="panel padded review-panel review-choice-editor">
    <summary>Edit question choices</summary>{fields}
  </details>
  return <section className="panel padded review-panel" aria-labelledby="question-choices-heading">
    <h2 id="question-choices-heading">Questions to count</h2>{fields}
  </section>
}

function ChoiceSelection({ group, questions, saved, submission, busy, onSave }: {
  group: ChoiceGroup
  questions: RubricQuestion[]
  saved: string[]
  submission: Submission
  busy: boolean
  onSave: (selected: Set<string>) => void
}) {
  const [selected, setSelected] = useState(() => new Set(saved.length <= group.requiredCount ? saved : []))
  const changed = selected.size !== saved.length || saved.some(id => !selected.has(id))
  return <fieldset className="choice-form choice-selection" disabled={busy}>
    <legend>Choose {group.requiredCount} of {questions.length} questions</legend>
    <p className="muted">{group.instruction}</p>
    <div className="choice-options">{questions.map(question => {
      const result = submission.results[question.id]
      return <label className="check-label" key={question.id}>
        <input type="checkbox" checked={selected.has(question.id)} onChange={event => {
          const checked = event.target.checked
          setSelected(previous => {
            const next = new Set(previous)
            if (checked) next.add(question.id)
            else next.delete(question.id)
            return next
          })
        }} />
        Question {question.label}{result && <span className="muted">· {questionMarks(result)} / {question.maxMarks}</span>}
      </label>
    })}</div>
    <div className="choice-actions">
      <span className="muted" aria-live="polite">{selected.size} of {group.requiredCount} selected</span>
      <button className="button secondary compact" disabled={!changed || selected.size !== group.requiredCount} onClick={() => onSave(selected)}>Save selection</button>
    </div>
  </fieldset>
}
