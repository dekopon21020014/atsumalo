import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createEventService, submitAnswerService, ValidationError } from './events'
import { db } from '@/lib/firebase'
import type { AuthorizedEvent } from '@/lib/auth/authorize-event'

// モック化
vi.mock('@/lib/firebase', () => {
  class FieldPath {
    segments: string[]
    constructor(...segments: string[]) {
      this.segments = segments
    }
  }
  return {
    db: {
      collection: vi.fn(),
      batch: vi.fn(),
    },
    FieldValue: {
      serverTimestamp: vi.fn(),
      arrayUnion: vi.fn((v: unknown) => ({ arrayUnion: v })),
    },
    FieldPath,
  }
})

const validEvent = {
  name: 'テストイベント',
  eventType: 'onetime' as const,
  scheduleTypes: [{ id: 'av', label: '○', color: 'bg-green-200 text-green-800', isAvailable: true }],
  dateTimeOptions: ['12/1(日)'],
}

const onetimeEventData = {
  eventType: 'onetime',
  dateTimeOptions: ['12/1(日)'],
  scheduleTypes: [
    { id: 'av', label: '○', color: 'bg-green-200 text-green-800', isAvailable: true },
    { id: 'ng', label: '✕', color: 'bg-red-200 text-red-800', isAvailable: false },
  ],
  gradeOptions: ['M1'],
  gradeOrder: { M1: 4 },
}

function createAuthorizedEvent(
  opts: {
    id?: string
    requireParticipantToken?: boolean
    eventData?: Record<string, unknown>
  } = {},
) {
  const participantRef = { id: 'test-participant-id' }
  const batch = {
    set: vi.fn(),
    update: vi.fn(),
    commit: vi.fn().mockResolvedValue(undefined),
  }
  vi.mocked(db.batch).mockReturnValue(batch as never)
  const ref = {
    id: opts.id ?? 'test-event',
    collection: vi.fn().mockReturnValue({ doc: vi.fn().mockReturnValue(participantRef) }),
  }
  const auth = {
    eventSnap: { ref, data: () => opts.eventData ?? onetimeEventData },
    requireParticipantToken: opts.requireParticipantToken ?? false,
  } as unknown as AuthorizedEvent
  return { auth, batch, participantRef }
}

describe('Event Services', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('createEventService', () => {
    it('正常にイベントを作成できること', async () => {
      const mockAdd = vi.fn().mockResolvedValue({ id: 'test-event-id' })
      vi.mocked(db.collection).mockReturnValue({ add: mockAdd } as never)

      const id = await createEventService(validEvent)

      expect(id).toBe('test-event-id')
      expect(mockAdd).toHaveBeenCalled()

      const payload = mockAdd.mock.calls[0][0]
      expect(payload.name).toBe('テストイベント')
      expect(payload.eventType).toBe('onetime')
    })

    it('スキーマに合わない入力は ValidationError になり保存しないこと', async () => {
      const mockAdd = vi.fn()
      vi.mocked(db.collection).mockReturnValue({ add: mockAdd } as never)

      await expect(createEventService({ ...validEvent, name: '' })).rejects.toBeInstanceOf(ValidationError)
      await expect(createEventService({ ...validEvent, scheduleTypes: 'x' })).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({ ...validEvent, dateTimeOptions: Array(101).fill('a') }),
      ).rejects.toBeInstanceOf(ValidationError)
      // onetime なのに dateTimeOptions がない（superRefine）
      await expect(
        createEventService({ ...validEvent, dateTimeOptions: undefined }),
      ).rejects.toBeInstanceOf(ValidationError)
      // isAvailable が1つもない / 全選択肢が isAvailable（参加可能数が回答者総数になる）
      const type = (id: string, isAvailable: boolean) => ({
        id, label: id, color: 'bg-green-200 text-green-800', isAvailable,
      })
      await expect(
        createEventService({ ...validEvent, scheduleTypes: [type('maybe', false), type('unavailable', false)] }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({
          ...validEvent,
          scheduleTypes: [type('available', true), type('maybe', true), type('unavailable', true)],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      // 軸・候補の重複、空配列、選択肢id重複、セルキー衝突
      await expect(
        createEventService({ ...validEvent, dateTimeOptions: ['12/1(日)', '12/1(日)'] }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({ ...validEvent, dateTimeOptions: [] }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({
          ...validEvent,
          scheduleTypes: [type('av', true), type('av', false)],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({
          name: '衝突',
          eventType: 'recurring',
          xAxis: ['a-b', 'a'],
          yAxis: ['c', 'b-c'],
          scheduleTypes: [type('av', true), type('ng', false)],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        createEventService({
          name: '軸重複',
          eventType: 'recurring',
          xAxis: ['月', '月'],
          yAxis: ['1'],
          scheduleTypes: [type('av', true), type('ng', false)],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      expect(mockAdd).not.toHaveBeenCalled()
    })
  })

  describe('submitAnswerService', () => {
    const answer = {
      eventId: 'test-event',
      name: 'Test User',
      grade: 'M1',
      schedule: [{ dateTime: '12/1(日)', typeId: 'av' }],
    }

    it('正常に回答を保存できること（回答とイベント更新は同一バッチ）', async () => {
      const { auth, batch, participantRef } = createAuthorizedEvent()

      const result = await submitAnswerService(auth, answer)

      expect(result).toEqual({ id: 'test-participant-id', editToken: '' })
      expect(batch.set).toHaveBeenCalledWith(
        participantRef,
        expect.objectContaining({ name: 'Test User' }),
      )
      expect(batch.set.mock.calls[0][1].editToken).toBeUndefined()
      // 既存 grade なので gradeOptions は触らず updatedAt のみ
      expect(Object.keys(batch.update.mock.calls[0][1])).toEqual(['updatedAt'])
      expect(batch.commit).toHaveBeenCalledTimes(1)
    })

    it('トークン必須のイベントでは editToken を発行して返すこと', async () => {
      const { auth, batch } = createAuthorizedEvent({ requireParticipantToken: true })

      const result = await submitAnswerService(auth, answer)

      expect(result.editToken).toMatch(/^[0-9a-f-]{36}$/)
      expect(batch.set.mock.calls[0][1].editToken).toBe(result.editToken)
    })

    it('新規 grade の gradePriority は FieldPath で gradeOrder を更新すること（"." を含む grade でもネストしない）', async () => {
      const { auth, batch } = createAuthorizedEvent()

      await submitAnswerService(auth, { ...answer, grade: 'a.b', gradePriority: 3 })

      const [, field1, value1, field2, value2] = batch.update.mock.calls[0]
      expect(field1).toBe('gradeOptions')
      expect(value1).toEqual({ arrayUnion: 'a.b' })
      expect((field2 as { segments: string[] }).segments).toEqual(['gradeOrder', 'a.b'])
      expect(value2).toBe(3)
    })

    it('イベント定義と合わない回答は ValidationError になり保存しないこと', async () => {
      const { auth, batch } = createAuthorizedEvent()

      await expect(
        submitAnswerService(auth, { ...answer, schedule: { '12/1(日)': 'av' } }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, {
          ...answer,
          schedule: [{ dateTime: '12/2(月)', typeId: 'av' }],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, {
          ...answer,
          schedule: [{ dateTime: '12/1(日)', typeId: 'unknown' }],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, { ...answer, schedule: [] }),
      ).rejects.toBeInstanceOf(ValidationError)
      expect(batch.commit).not.toHaveBeenCalled()
    })

    it('recurring は全セル過不足なしの回答だけ受け付けること', async () => {
      const recurringData = {
        eventType: 'recurring',
        xAxis: ['月', '火'],
        yAxis: ['1'],
        scheduleTypes: onetimeEventData.scheduleTypes,
        gradeOptions: ['M1'],
        gradeOrder: { M1: 4 },
      }
      const { auth, batch } = createAuthorizedEvent({ eventData: recurringData })

      await submitAnswerService(auth, {
        ...answer,
        schedule: { '月-1': 'av', '火-1': 'ng' },
      })
      expect(batch.commit).toHaveBeenCalledTimes(1)

      await expect(
        submitAnswerService(auth, { ...answer, schedule: { '月-1': 'av' } }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, {
          ...answer,
          schedule: { '月-1': 'av', '火-1': 'ng', '水-1': 'av' },
        }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, {
          ...answer,
          schedule: [{ dateTime: '月-1', typeId: 'av' }],
        }),
      ).rejects.toBeInstanceOf(ValidationError)
    })

    it('スキーマに合わない入力は ValidationError になり保存しないこと', async () => {
      const { auth, batch } = createAuthorizedEvent()

      await expect(submitAnswerService(auth, { ...answer, name: '' })).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, { ...answer, schedule: { cell: { nested: true } } }),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        submitAnswerService(auth, { ...answer, comment: 'x'.repeat(1001) }),
      ).rejects.toBeInstanceOf(ValidationError)
      expect(batch.commit).not.toHaveBeenCalled()
    })

    it('認可済みイベントと eventId が異なる場合は ValidationError になること', async () => {
      const { auth, batch } = createAuthorizedEvent({ id: 'other-event' })

      await expect(submitAnswerService(auth, answer)).rejects.toThrow('eventId が一致しません')
      expect(batch.commit).not.toHaveBeenCalled()
    })
  })
})
