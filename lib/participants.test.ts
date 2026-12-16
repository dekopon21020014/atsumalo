import { describe, expect, it } from 'vitest'
import { toPublicParticipant } from './participants'

describe('toPublicParticipant', () => {
  it('editToken を取り除くこと', () => {
    const result = toPublicParticipant('p1', {
      name: 'Alice',
      schedule: { '月-1': 'available' },
      editToken: 'secret-token',
    })
    expect(result).toEqual({
      id: 'p1',
      name: 'Alice',
      schedule: { '月-1': 'available' },
    })
    expect(result).not.toHaveProperty('editToken')
  })

  it('editToken が無い場合はそのまま返すこと', () => {
    expect(toPublicParticipant('p2', { name: 'Bob' })).toEqual({
      id: 'p2',
      name: 'Bob',
    })
  })
})
