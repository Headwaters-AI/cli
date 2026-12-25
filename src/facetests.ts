/** A face's tests (POST /v1/faces/{face}/tests): questions about what its person chose, and how often it is right. */
export interface FaceTest {
  id: string
  question: string
  options: string[]
  answer: number
  pick: number
  right: boolean
  source: string | null
  created_at: string | null
}
export interface FaceTests {
  data: FaceTest[]
  fidelity: number | null
  fidelity_tests: number
}
export const WINDOW = 100

/** `73% (its latest 100 tests)`, or how many of the 100 it still needs. */
export const fidelityWords = (fidelity: number | null | undefined, tests: number | null | undefined): string =>
  typeof fidelity === 'number'
    ? `${Math.round(fidelity)}% (right on its latest ${WINDOW} tests; guessing scores 25%)`
    : `not known yet: ${tests ?? 0} of ${WINDOW} tests answered`

export const testLines = (t: FaceTest): string[] => [
  `${t.right ? '✓' : '✕'} ${t.question}`,
  ...(t.right ? [`    ${t.options[t.answer]}`] : [`    chose:  ${t.options[t.answer]}`, `    picked: ${t.options[t.pick]}`]),
]
