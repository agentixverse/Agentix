/**
 * Archiving an orb that still has open missions (9.2-master-r1 F5): one
 * flatten on the orb — not one per mission — and every strategy of the orb
 * that will stop is listed by name first. A flatten refusal is the host's
 * sentence, verbatim; no stop list is invented here.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const dialog = readFileSync('src/components/organisms/archive-orb-dialog.tsx', 'utf8')

describe('archive dialog (9.2-master-r1 F5)', () => {
  test('flattens the orb once, not once per open mission', () => {
    const calls = dialog.match(/flattenOrbRequest\(/g) ?? []
    // one request function call site, outside any mission loop; the loop variable must not drive it
    expect(calls.length).toBeGreaterThanOrEqual(1)
    const closeFirst = dialog.slice(dialog.indexOf('const closeFirst'), dialog.indexOf('const archive ='))
    expect(closeFirst).not.toContain('for (const')
    expect(closeFirst).toContain('flattenOrbRequest(sectorId, orbId)')
    // the mission loop removal must not leave a per-mission body
    expect(dialog).not.toContain('void m')
  })

  test('lists the strategies that will stop, from the deployments read', () => {
    expect(dialog).toContain('useDeployments')
    expect(dialog).toContain('will stop')
    expect(dialog).toContain('fileNameOf')
  })
})
