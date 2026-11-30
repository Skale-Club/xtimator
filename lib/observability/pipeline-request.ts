import { AsyncLocalStorage } from 'node:async_hooks'

const pipelineRequest = new AsyncLocalStorage<{ attemptId: string; requestId: string }>()

/** Keep nested generation graph journal writes associated with their dispatch. */
export function runWithPipelineRequest<T>(attemptId: string, requestId: string, run: () => T): T {
  return pipelineRequest.run({ attemptId, requestId }, run)
}

export function getPipelineRequestId(attemptId: string): string | undefined {
  const context = pipelineRequest.getStore()
  return context?.attemptId === attemptId ? context.requestId : undefined
}
