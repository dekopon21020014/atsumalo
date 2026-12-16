import { db, FieldValue, FieldPath } from "@/lib/firebase"
import { hashPassword } from "@/lib/password-utils"
import type { AuthorizedEvent } from "@/lib/auth/authorize-event"
import { defaultGradeOptions, defaultGradeOrder } from "@/lib/constants"
import { eventSchema } from "@/lib/validations/event"
import {
  participantSchema,
  resolveGradeUpdate,
  validateScheduleAgainstEvent,
} from "@/lib/validations/participant"
import { randomUUID } from "crypto"
import type { ZodError } from "zod"

/**
 * 入力値が不正な場合に投げるエラー。
 * message はユーザーに提示してよい内容（バリデーションメッセージ）のみを持つ。
 * それ以外の例外は内部エラーとして扱い、呼び出し側で詳細を隠すこと。
 */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ValidationError"
  }
}

function firstIssueMessage(error: ZodError): string {
  return error.issues[0]?.message || "入力内容に誤りがあります"
}

/**
 * イベントを作成する。REST / MCP の両方から呼ばれるため、ここで必ずスキーマ検証を行う。
 * @throws ValidationError 入力が eventSchema を満たさない場合
 */
export async function createEventService(input: unknown): Promise<string> {
  const parsed = eventSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(firstIssueMessage(parsed.error))
  }

  const {
    name,
    description,
    eventType,
    xAxis,
    yAxis,
    dateTimeOptions,
    scheduleTypes,
    gradeOptions,
    gradeOrder,
    password,
  } = parsed.data

  const grades = gradeOptions && gradeOptions.length > 0 ? gradeOptions : defaultGradeOptions
  const order = gradeOrder && Object.keys(gradeOrder).length > 0 ? gradeOrder : defaultGradeOrder

  const pass = typeof password === "string" ? password.trim() : ""
  const passwordHash = pass ? await hashPassword(pass) : ""

  const payload: Record<string, unknown> = {
    name,
    description: description || "",
    eventType,
    scheduleTypes,
    gradeOptions: grades,
    gradeOrder: order,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...(passwordHash ? { password: passwordHash } : {}),
  }

  if (eventType === "recurring") {
    payload.xAxis = xAxis || []
    payload.yAxis = yAxis || []
  } else {
    payload.dateTimeOptions = dateTimeOptions || []
  }

  const docRef = await db.collection("events").add(payload)
  return docRef.id
}

export type SubmitAnswerResult = { id: string; editToken: string }

/**
 * 回答を保存する。認可は呼び出し側で authorizeEventAccess により済ませ、その結果を渡すこと
 * （認可を二重に行わないため）。スキーマ検証はここで必ず行う。
 * @throws ValidationError 入力が participantSchema を満たさない、または eventId が一致しない場合
 */
export async function submitAnswerService(
  auth: AuthorizedEvent,
  input: unknown,
): Promise<SubmitAnswerResult> {
  const parsed = participantSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(firstIssueMessage(parsed.error))
  }

  const { eventId, name, grade, gradePriority, schedule, comment: rawComment } = parsed.data
  const eventRef = auth.eventSnap.ref

  if (eventId !== eventRef.id) {
    throw new ValidationError("eventId が一致しません")
  }

  // 回答内容をイベント定義と照合する（形式違い・存在しないセル/選択肢・過不足を弾く）
  const eventData = auth.eventSnap.data() || {}
  const scheduleError = validateScheduleAgainstEvent(eventData, schedule)
  if (scheduleError) {
    throw new ValidationError(scheduleError)
  }

  const comment = rawComment?.trim() ?? ""

  const participantData: Record<string, unknown> = {
    name,
    grade,
    schedule,
    comment,
    createdAt: FieldValue.serverTimestamp(),
  }

  const editToken = auth.requireParticipantToken ? randomUUID() : ""
  if (editToken) {
    participantData.editToken = editToken
  }

  const gradeUpdate = resolveGradeUpdate(eventData, grade, gradePriority)

  // 回答保存とイベント側更新を同一バッチで行う。別々に書くと、イベント更新の
  // 失敗時に回答だけ残って editToken がクライアントに渡らず、本人が編集できなくなる。
  const participantRef = eventRef.collection("participants").doc()
  const batch = db.batch()
  batch.set(participantRef, participantData)
  if (gradeUpdate.addToOptions && gradeUpdate.priorityToSet != null) {
    // grade を文字列連結でフィールドパスにすると "." を含む値でネストしたフィールドを
    // 書き換えられてしまうため、FieldPath で 1 セグメントとして扱う
    batch.update(
      eventRef,
      "gradeOptions",
      FieldValue.arrayUnion(grade),
      new FieldPath("gradeOrder", grade),
      gradeUpdate.priorityToSet,
      "updatedAt",
      FieldValue.serverTimestamp(),
    )
  } else if (gradeUpdate.addToOptions) {
    batch.update(eventRef, {
      gradeOptions: FieldValue.arrayUnion(grade),
      updatedAt: FieldValue.serverTimestamp(),
    })
  } else {
    batch.update(eventRef, { updatedAt: FieldValue.serverTimestamp() })
  }
  await batch.commit()

  return { id: participantRef.id, editToken }
}
