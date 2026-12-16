import { z } from "zod";

// REST (/api/events/[eventId]/participants) と MCP (submit_answer) の両方で使う共通スキーマ。
export const participantSchema = z.object({
  eventId: z.string().min(1, "eventId が必要です").max(100)
    .describe("ID of the event to answer"),
  name: z.string().min(1, "名前が必要です").max(100, "名前は100文字以内で入力してください")
    .describe("Participant name"),
  grade: z.string().min(1, "所属/役職が必要です").max(50, "所属/役職は50文字以内で入力してください")
    .describe("Participant grade/role (one of the event's gradeOptions, or a new one)"),
  gradePriority: z.number().int().optional()
    .describe("Optional sort priority for a newly added grade"),
  comment: z.string().max(1000, "コメントは1000文字以内で入力してください").optional().nullable()
    .describe("Optional comment"),
  // 上限はイベント定義の上限（軸100×100=10000セル、セルキー最大50+1+50=101文字、
  // 候補日時100件）と整合させる。正規の回答が上限で弾かれないようにするため。
  schedule: z.union([
    z.record(z.string().max(101), z.string().max(50)).refine(
      (val) => Object.keys(val).length <= 10000,
      { message: "スケジュールの項目数が多すぎます（最大10000件）" }
    ),
    z.array(
      z.object({
        dateTime: z.string().max(50),
        typeId: z.string().max(50),
      })
    ).max(100, "スケジュールの項目数が多すぎます（最大100件）")
  ]).describe(
    "recurring: map of '<x>-<y>' cell key to scheduleType id. onetime: array of {dateTime, typeId}",
  ),
});

export type ParticipantInput = z.infer<typeof participantSchema>;

/** イベントドキュメントのうち回答照合に必要な部分（Firestore の生データ想定） */
export type EventDefinition = {
  eventType?: unknown
  xAxis?: unknown
  yAxis?: unknown
  dateTimeOptions?: unknown
  scheduleTypes?: unknown
  gradeOptions?: unknown
  gradeOrder?: unknown
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : []
}

function scheduleTypeIds(event: EventDefinition): Set<string> {
  if (!Array.isArray(event.scheduleTypes)) return new Set()
  return new Set(
    event.scheduleTypes
      .map((t) =>
        t && typeof t === "object" && typeof (t as { id?: unknown }).id === "string"
          ? (t as { id: string }).id
          : null,
      )
      .filter((id): id is string => id !== null),
  )
}

/**
 * 回答 schedule がイベント定義と一致するか照合する。
 * 問題があればユーザー提示可能なエラーメッセージ、なければ null を返す。
 * - recurring: オブジェクト形式で、キー集合が軸の全セルと過不足なく一致し、
 *   値がすべて scheduleTypes の id であること
 * - onetime: 配列形式で、候補日時すべてに重複なく回答し、typeId が有効であること
 */
export function validateScheduleAgainstEvent(
  event: EventDefinition,
  schedule: ParticipantInput["schedule"],
): string | null {
  const typeIds = scheduleTypeIds(event)
  if (typeIds.size === 0) {
    return "イベントの予定タイプが設定されていません"
  }

  if (event.eventType === "onetime") {
    if (!Array.isArray(schedule)) {
      return "このイベントの回答は候補日時ごとの配列形式で指定してください"
    }
    const options = stringArray(event.dateTimeOptions)
    if (options.length === 0) {
      return "イベントの候補日時が設定されていません"
    }
    const seen = new Set<string>()
    for (const entry of schedule) {
      if (!options.includes(entry.dateTime)) {
        return `候補にない日時への回答があります: ${entry.dateTime}`
      }
      if (seen.has(entry.dateTime)) {
        return `同じ日時への回答が重複しています: ${entry.dateTime}`
      }
      seen.add(entry.dateTime)
      if (!typeIds.has(entry.typeId)) {
        return `存在しない予定タイプです: ${entry.typeId}`
      }
    }
    if (seen.size !== options.length) {
      return "すべての候補日時に回答してください"
    }
    return null
  }

  // recurring（eventType が不正な旧データも GET と同様に recurring 扱い）
  if (Array.isArray(schedule) || typeof schedule !== "object" || schedule === null) {
    return "このイベントの回答はセルキーごとのオブジェクト形式で指定してください"
  }
  const xAxis = stringArray(event.xAxis)
  const yAxis = stringArray(event.yAxis)
  if (xAxis.length === 0 || yAxis.length === 0) {
    return "イベントの軸が設定されていません"
  }
  const expectedKeys = new Set<string>()
  for (const x of xAxis) {
    for (const y of yAxis) {
      expectedKeys.add(`${x}-${y}`)
    }
  }
  const keys = Object.keys(schedule)
  for (const key of keys) {
    if (!expectedKeys.has(key)) {
      return `存在しないセルへの回答があります: ${key}`
    }
    if (!typeIds.has(schedule[key])) {
      return `存在しない予定タイプです: ${schedule[key]}`
    }
  }
  if (keys.length !== expectedKeys.size) {
    return "すべてのセルに回答してください"
  }
  return null
}

export const MAX_GRADE_OPTIONS = 20
export const MAX_GRADE_PRIORITY = 1000

export type GradeUpdate = {
  /** gradeOptions にこの grade を追加すべきか */
  addToOptions: boolean
  /** gradeOrder に書き込む優先度（書き込まない場合は null） */
  priorityToSet: number | null
}

/**
 * 回答に伴う所属/役職まわりのイベント更新内容を決める。
 * - 既に gradeOrder にある grade の優先度はクライアント値で上書きしない
 * - 新規 grade の追加は gradeOptions 上限（20件）まで。上限超過時は追加せず
 *   回答自体は保存する（自由入力の所属で回答が失われる方が実害が大きいため）
 * - 新規追加時の優先度は 0〜1000 に丸める。未指定なら末尾相当の値を割り当てる
 */
export function resolveGradeUpdate(
  event: EventDefinition,
  grade: string,
  gradePriority: number | undefined,
): GradeUpdate {
  const options = stringArray(event.gradeOptions)
  const order =
    event.gradeOrder && typeof event.gradeOrder === "object"
      ? (event.gradeOrder as Record<string, unknown>)
      : {}
  const inOptions = options.includes(grade)
  const inOrder = typeof order[grade] === "number"

  if (inOptions) {
    return { addToOptions: false, priorityToSet: null }
  }
  if (options.length >= MAX_GRADE_OPTIONS) {
    return { addToOptions: false, priorityToSet: null }
  }
  if (inOrder) {
    // 選択肢からは消えたが優先度が残っている grade は、優先度を保って復帰させる
    return { addToOptions: true, priorityToSet: null }
  }
  const priority =
    gradePriority == null
      ? options.length + 1
      : Math.min(MAX_GRADE_PRIORITY, Math.max(0, Math.trunc(gradePriority)))
  return { addToOptions: true, priorityToSet: priority }
}
