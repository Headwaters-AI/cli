import {readInput} from '../utils.js'
import type {Given} from './connectors.js'

/** A connector's answers as the harness hands them in: --given (a file, or - for stdin), or the list an --apply carries. */
export async function readGiven(cmd: {error(message: string): never}, from: string | undefined, carried: unknown = []): Promise<Given[]> {
  let given = carried
  if (from !== undefined) {
    try {
      given = JSON.parse(await readInput(from))
    } catch (err) {
      cmd.error(`--given: could not read the connector's answers: ${(err as Error).message}`)
    }
  }
  if (!Array.isArray(given) || given.some((g) => typeof g?.tool !== 'string' || !g.args || typeof g.args !== 'object')) {
    cmd.error('The connector\'s answers are a list of {"tool", "args", "result"}.')
  }
  return given as Given[]
}
