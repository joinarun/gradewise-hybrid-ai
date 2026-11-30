export interface InputDocument {
  name: string
  mimeType: string
  blob: Blob
}

export interface StoredFile {
  name: string
  mimeType: string
  path: string
  size: number
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Region {
  page: number
  box: Box
}

export interface ImageInput {
  page: number
  mimeType: 'image/jpeg' | 'image/png'
  blob: Blob
}

export type AIRoute = 'device' | 'cloud'
export type DeviceStatus = 'unavailable' | 'downloadable' | 'downloading' | 'ready'

export interface TokenUsage {
  input?: number
  output?: number
  total?: number
  thinking?: number
}

export interface AIResponse<T> {
  value: T
  source: AIRoute
  tokens?: TokenUsage
}

export interface RubricCriterion {
  id: string
  description: string
  maxMarks: number
}

export interface RubricQuestion {
  id: string
  label: string
  prompt: string
  modelAnswer: string
  maxMarks: number
  kind: 'prose' | 'equation' | 'diagram' | 'other'
  criteria: RubricCriterion[]
}

export interface ChoiceGroup {
  id: string
  questionIds: string[]
  requiredCount: number
  instruction: string
}

export interface RubricDraft {
  questions: RubricQuestion[]
  choiceGroups: ChoiceGroup[]
  issues?: string[]
}

export interface Rubric extends RubricDraft {
  versionId: string
  createdAt: number
}

export interface DetectedRegion {
  label: string
  box: Box
  anchor: string
  continuation: boolean
  readable: boolean
  sharedVisual?: boolean
}

export interface LayoutDetection {
  regions: DetectedRegion[]
  uncertain: boolean
}

export interface CriterionGrade {
  criterionId: string
  marks: number
  evidence: string
  page: number
  feedback: string
}

export interface GradeDraft {
  criteria: CriterionGrade[]
  comment: string
  readability: 'clear' | 'uncertain' | 'unreadable'
  uncertain: boolean
  transcript: string
}

export interface GradingAI {
  deviceStatus(): Promise<DeviceStatus>
  prepareDevice(onProgress: (fraction: number) => void): Promise<void>
  generateRubric(question: InputDocument, model: InputDocument): Promise<AIResponse<RubricDraft>>
  locate(route: AIRoute, page: ImageInput, questions: RubricQuestion[], previousPageLabels?: string[]): Promise<AIResponse<LayoutDetection>>
  grade(route: AIRoute, question: RubricQuestion, evidence: ImageInput[], reference?: InputDocument): Promise<AIResponse<GradeDraft>>
}

export type RecordMaintenance = 'uploading' | 'upload_failed' | 'deleting'

export interface Exam {
  id: string
  title: string
  createdAt: number
  questionFile: StoredFile
  modelFile: StoredFile
  rubricVersionId?: string
  maintenance?: RecordMaintenance
}

export interface AnswerMapping {
  status: 'mapped' | 'blank' | 'excluded' | 'review'
  regions: Region[]
  confirmed?: boolean
  statusBeforeExclusion?: 'mapped' | 'blank' | 'review'
  requiresCloud?: boolean
}

export interface QuestionResult {
  source: AIRoute | 'teacher'
  criteria: CriterionGrade[]
  comment: string
  updatedAt: number
  revisions?: { at: number; uid: string; previousSource: AIRoute | 'teacher'; previousMarks: number; previousComment: string }[]
}

export type SubmissionStatus = 'ready' | 'grading' | 'needs_review' | 'needs_approval' | 'finalized'

export interface Submission {
  id: string
  examId: string
  studentReference: string
  createdAt: number
  paper: StoredFile
  rubricVersionId: string
  pageCount: number
  status: SubmissionStatus
  mappings: Record<string, AnswerMapping>
  results: Record<string, QuestionResult>
  completedPages: number[]
  layoutReviewPages: number[]
  masks: Region[]
  excludedPages: number[]
  updatedAt: number
  maintenance?: RecordMaintenance
}

export type SubmissionPatch = Partial<Pick<Submission, 'status' | 'mappings' | 'results' | 'completedPages' | 'layoutReviewPages' | 'masks' | 'excludedPages'>>

export type SubmissionUpdate = SubmissionPatch | ((current: Submission) => SubmissionPatch)

export interface Attempt {
  id: string
  stage: 'rubric' | 'layout' | 'grading'
  route: AIRoute
  source?: AIRoute
  status: 'started' | 'accepted' | 'rejected' | 'failed'
  questionId?: string
  page?: number
  reason?: string
  tokens?: TokenUsage
  createdAt: number
}

export interface WorkspaceRepository {
  listExams(): Promise<Exam[]>
  getExam(examId: string): Promise<Exam>
  createExam(title: string, question: InputDocument, model: InputDocument): Promise<Exam>
  getRubric(examId: string, versionId: string): Promise<Rubric>
  approveRubric(examId: string, draft: RubricDraft): Promise<Rubric>
  readFile(file: StoredFile): Promise<Blob>
  listSubmissions(examId: string): Promise<Submission[]>
  getSubmission(examId: string, submissionId: string): Promise<Submission>
  createSubmission(exam: Exam, studentReference: string, paper: InputDocument, pageCount: number): Promise<Submission>
  updateSubmission(examId: string, submissionId: string, patch: SubmissionUpdate, leaseId?: string): Promise<Submission>
  acquireLease(examId: string, submissionId: string): Promise<string>
  renewLease(examId: string, submissionId: string, leaseId: string): Promise<void>
  releaseLease(examId: string, submissionId: string, leaseId: string): Promise<void>
  listAttempts(examId: string, submissionId?: string): Promise<Attempt[]>
  saveAttempt(examId: string, submissionId: string | undefined, attempt: Attempt, leaseId?: string): Promise<void>
  deleteSubmission(examId: string, submissionId: string): Promise<void>
  deleteExam(examId: string): Promise<void>
}

export interface Teacher {
  uid: string
  name: string
  email: string
  canViewActivity?: boolean
}
