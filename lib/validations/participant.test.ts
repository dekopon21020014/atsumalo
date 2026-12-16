import { describe, expect, it } from "vitest"
import {
  participantSchema,
  resolveGradeUpdate,
  validateScheduleAgainstEvent,
} from "./participant"
import { eventSchema } from "./event"

const recurringEvent = {
  eventType: "recurring",
  xAxis: ["月", "火"],
  yAxis: ["1", "2"],
  scheduleTypes: [
    { id: "av", label: "○", color: "c", isAvailable: true },
    { id: "ng", label: "✕", color: "c", isAvailable: false },
  ],
  gradeOptions: ["M1"],
  gradeOrder: { M1: 4 },
}

describe("validateScheduleAgainstEvent", () => {
  it("recurring の全セル回答を通す", () => {
    expect(
      validateScheduleAgainstEvent(recurringEvent, {
        "月-1": "av",
        "月-2": "ng",
        "火-1": "av",
        "火-2": "av",
      }),
    ).toBeNull()
  })

  it("recurring の不足・余分・不正id・形式違いを弾く", () => {
    expect(
      validateScheduleAgainstEvent(recurringEvent, { "月-1": "av" }),
    ).toMatch(/すべてのセル/)
    expect(
      validateScheduleAgainstEvent(recurringEvent, {
        "月-1": "av",
        "月-2": "ng",
        "火-1": "av",
        "火-2": "av",
        "水-1": "av",
      }),
    ).toMatch(/存在しないセル/)
    expect(
      validateScheduleAgainstEvent(recurringEvent, {
        "月-1": "xx",
        "月-2": "ng",
        "火-1": "av",
        "火-2": "av",
      }),
    ).toMatch(/存在しない予定タイプ/)
    expect(
      validateScheduleAgainstEvent(recurringEvent, [
        { dateTime: "月-1", typeId: "av" },
      ]),
    ).toMatch(/オブジェクト形式/)
    expect(validateScheduleAgainstEvent(recurringEvent, {})).toMatch(
      /すべてのセル/,
    )
  })

  it("onetime の重複・不足・形式違いを弾く", () => {
    const onetimeEvent = {
      eventType: "onetime",
      dateTimeOptions: ["12/1", "12/2"],
      scheduleTypes: recurringEvent.scheduleTypes,
    }
    expect(
      validateScheduleAgainstEvent(onetimeEvent, [
        { dateTime: "12/1", typeId: "av" },
        { dateTime: "12/2", typeId: "ng" },
      ]),
    ).toBeNull()
    expect(
      validateScheduleAgainstEvent(onetimeEvent, [
        { dateTime: "12/1", typeId: "av" },
        { dateTime: "12/1", typeId: "ng" },
      ]),
    ).toMatch(/重複/)
    expect(
      validateScheduleAgainstEvent(onetimeEvent, [
        { dateTime: "12/1", typeId: "av" },
      ]),
    ).toMatch(/すべての候補日時/)
    expect(
      validateScheduleAgainstEvent(onetimeEvent, { "12/1": "av" }),
    ).toMatch(/配列形式/)
  })
})

describe("resolveGradeUpdate", () => {
  it("既存 grade の優先度はクライアント値で上書きしない", () => {
    expect(resolveGradeUpdate(recurringEvent, "M1", 999)).toEqual({
      addToOptions: false,
      priorityToSet: null,
    })
  })

  it("新規 grade は追加し、優先度を 0〜1000 に丸める", () => {
    expect(resolveGradeUpdate(recurringEvent, "社会人", 99999)).toEqual({
      addToOptions: true,
      priorityToSet: 1000,
    })
    expect(resolveGradeUpdate(recurringEvent, "社会人", -5)).toEqual({
      addToOptions: true,
      priorityToSet: 0,
    })
    expect(resolveGradeUpdate(recurringEvent, "社会人", undefined)).toEqual({
      addToOptions: true,
      priorityToSet: 2,
    })
  })

  it("gradeOptions 上限20件では追加しない（回答自体は保存される）", () => {
    const full = {
      ...recurringEvent,
      gradeOptions: Array.from({ length: 20 }, (_, i) => `g${i}`),
      gradeOrder: {},
    }
    expect(resolveGradeUpdate(full, "新規", 1)).toEqual({
      addToOptions: false,
      priorityToSet: null,
    })
  })
})

describe("上限の整合", () => {
  it("軸100×100・キー長101の回答がスキーマを通る", () => {
    const schedule: Record<string, string> = {}
    for (let i = 0; i < 100; i++) {
      for (let j = 0; j < 100; j++) {
        schedule[`${"x".repeat(50)}${i}-${"y".repeat(49)}${j}`.slice(0, 101)] =
          "av"
      }
    }
    const result = participantSchema.safeParse({
      eventId: "e",
      name: "n",
      grade: "M1",
      schedule,
    })
    expect(result.success).toBe(true)
  })
})

describe("eventSchema の追加バリデーション", () => {
  const base = {
    name: "テスト",
    eventType: "recurring" as const,
    xAxis: ["月"],
    yAxis: ["1"],
    scheduleTypes: [
      { id: "av", label: "○", color: "c", isAvailable: true },
      { id: "ng", label: "✕", color: "c", isAvailable: false },
    ],
  }

  it("空文字・空白のみのラベルを弾く", () => {
    expect(eventSchema.safeParse({ ...base, xAxis: ["  "] }).success).toBe(false)
    expect(
      eventSchema.safeParse({
        ...base,
        scheduleTypes: [
          { id: "av", label: "", color: "c", isAvailable: true },
          { id: "ng", label: "✕", color: "c", isAvailable: false },
        ],
      }).success,
    ).toBe(false)
  })

  it("gradeOptions の重複と gradeOrder の上限を弾く", () => {
    expect(
      eventSchema.safeParse({ ...base, gradeOptions: ["M1", "M1"] }).success,
    ).toBe(false)
    const gradeOrder = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`g${i}`, i]),
    )
    expect(eventSchema.safeParse({ ...base, gradeOrder }).success).toBe(false)
    expect(
      eventSchema.safeParse({ ...base, gradeOrder: { M1: 1001 } }).success,
    ).toBe(false)
  })

  it("正常な定義は通る", () => {
    expect(eventSchema.safeParse(base).success).toBe(true)
  })
})
