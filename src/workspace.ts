import type { GradingAI, InputDocument, Teacher, WorkspaceRepository } from './types'

export interface Workspace {
  repository: WorkspaceRepository
  ai: GradingAI
  teacher: Teacher
  autoFinalize: boolean
  sample?: { question: InputDocument; model: InputDocument; paper: InputDocument }
}
