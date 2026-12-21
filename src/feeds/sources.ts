/**
 * Sources (#2521): what the person allowed on a URI prefix (a grant), and a source's new version (a
 * report), which opens again every premise that refs that source at another version.
 */
import type {HwClient} from '../client.js'

/** Allow read (or read and write) on every source under a prefix. */
export async function putGrant(client: HwClient, uriPrefix: string, access: 'read' | 'read_write' = 'read'): Promise<void> {
  await client.put('/v1/grants', {body: {uri_prefix: uriPrefix, access}})
}

/** Remove the grant on a prefix; one that is not there is not an error. */
export async function dropGrant(client: HwClient, uriPrefix: string): Promise<void> {
  try {
    await client.delete(`/v1/grants?${new URLSearchParams({uri_prefix: uriPrefix})}`)
  } catch (err) {
    if ((err as {statusCode?: number}).statusCode !== 404) throw err
  }
}

/** Report each source at its version; the premises opened again, across the person's states. */
export async function reportVersions(client: HwClient, versions: Array<{uri: string; version: string}>):
  Promise<Array<{state_id: string; key: string; uri: string}>> {
  const out: Array<{state_id: string; key: string; uri: string}> = []
  for (const v of versions) {
    const r = await client.post('/v1/sources/report', {body: {uri: v.uri, version: v.version}}) as {reopened?: Array<{state_id: string; key: string}>}
    for (const x of r.reopened ?? []) out.push({state_id: x.state_id, key: x.key, uri: v.uri})
  }
  return out
}
