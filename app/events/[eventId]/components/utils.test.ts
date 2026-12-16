import { describe, expect, it } from 'vitest'
import { normalizeSchedule, pruneSelections } from './utils'

describe('normalizeSchedule', () => {
  it('現在の軸に無いキーを落とし、無いセルはデフォルトで埋める', () => {
    const result = normalizeSchedule(
      { '月-1': 'available', '火-1': 'unavailable', '水-1': 'available' },
      ['月', '火'],
      ['1', '2'],
      ['available', 'maybe', 'unavailable'],
      'available',
    )
    expect(result).toEqual({
      '月-1': 'available',
      '月-2': 'available',
      '火-1': 'unavailable',
      '火-2': 'available',
    })
  })

  it('削除された選択肢idはデフォルトに置き換える', () => {
    const result = normalizeSchedule(
      { '月-1': 'deleted-type' },
      ['月'],
      ['1'],
      ['available', 'unavailable'],
      'available',
    )
    expect(result).toEqual({ '月-1': 'available' })
  })
})

describe('pruneSelections', () => {
  it('現在の日時オプション・選択肢に無い選択を落とす', () => {
    const result = pruneSelections(
      {
        '12/21 10:00': 'available',
        '12/22 10:00': 'deleted-type',
        '12/23 10:00': 'maybe',
      },
      ['12/21 10:00', '12/22 10:00'],
      ['available', 'maybe', 'unavailable'],
    )
    expect(result).toEqual({ '12/21 10:00': 'available' })
  })
})
