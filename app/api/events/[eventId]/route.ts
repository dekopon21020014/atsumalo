import { NextRequest, NextResponse } from "next/server"
import { db } from "@/lib/firebase"
import { defaultGradeOptions, defaultGradeOrder } from "@/app/events/[eventId]/components/constants"
import { hashPassword } from "@/lib/password-utils"
import { authorizeEventAccess } from "@/lib/auth/authorize-event"
import { toPublicParticipant } from "@/lib/participants"
import { checkRateLimit } from "@/lib/rate-limit"
import { eventSchema } from "@/lib/validations/event"

interface ScheduleType {
  id: string
  label: string
  color: string
  isAvailable: boolean
}

type EventUpdatePayload = {
  name: string
  description: string
  eventType: "recurring" | "onetime"
  scheduleTypes: ScheduleType[]
  gradeOptions: string[]
  gradeOrder: Record<string, number>
  updatedAt: Date
  password?: string
  xAxis?: string[]
  yAxis?: string[]
  dateTimeOptions?: string[]
}

export async function GET(
  req: NextRequest,
  context: {
    params: Promise<{ eventId: string }>
  },
) {
  const { eventId } = await context.params
  // パスワード（総当たりロック付き）とトークンの両方を共通ヘルパーで検証する。
  // 以前はパスワードしか見ておらず、トークン必須イベントでも全回答が読めた。
  const authResult = await authorizeEventAccess(req, eventId)
  if ("response" in authResult) {
    return authResult.response
  }
  const eventSnap = authResult.eventSnap
  const data = eventSnap.data() || {}

  const eventType =
    data.eventType === "recurring" || data.eventType === "onetime"
      ? data.eventType
      : "recurring"

  const scheduleTypes: ScheduleType[] = Array.isArray(data.scheduleTypes)
    ? data.scheduleTypes
    : []

  const xAxis: string[] =
    eventType === "recurring" && Array.isArray(data.xAxis)
      ? data.xAxis
      : []
  const yAxis: string[] =
    eventType === "recurring" && Array.isArray(data.yAxis)
      ? data.yAxis
      : []

  const dateTimeOptions: string[] =
    eventType === "onetime" && Array.isArray(data.dateTimeOptions)
      ? data.dateTimeOptions
      : []

  const participantsSnap = await db
    .collection("events")
    .doc(eventId)
    .collection("participants")
    .orderBy("createdAt")
    .get()

  // editToken は回答者本人の編集用シークレットなのでレスポンスに含めない
  const participants = participantsSnap.docs.map((d) =>
    toPublicParticipant(d.id, d.data()),
  )

  return NextResponse.json({
    id: eventSnap.id,
    name: data.name,
    description: data.description,
    eventType,
    scheduleTypes,
    gradeOptions: Array.isArray(data.gradeOptions) ? data.gradeOptions : defaultGradeOptions,
    gradeOrder: typeof data.gradeOrder === "object" ? data.gradeOrder : defaultGradeOrder,
    ...(eventType === "recurring" ? { xAxis, yAxis } : { dateTimeOptions }),
    participants,
  })
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string }> },
) {
  // レートリミット (1分間に10回まで更新可能)
  const rateLimit = await checkRateLimit(req, 10, 60000)
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "リクエストが多すぎます。しばらく待ってから再度お試しください。" },
      { status: 429, headers: { "Retry-After": rateLimit.retryAfter.toString() } },
    )
  }

  const { eventId } = await params
  // GET と同じく共通ヘルパーで検証する（パスワード総当たりロックを迂回させない）
  const authResult = await authorizeEventAccess(req, eventId)
  if ("response" in authResult) {
    return authResult.response
  }
  const eventRef = authResult.eventSnap.ref

  const json = await req.json()

  // Zodによるバリデーション
  const parseResult = eventSchema.safeParse(json)

  if (!parseResult.success) {
    // 最初のバリデーションエラーメッセージを返す
    return NextResponse.json(
      { error: parseResult.error.issues[0]?.message || "入力内容に誤りがあります" },
      { status: 400 },
    )
  }

  const {
    name,
    description,
    eventType,
    scheduleTypes,
    xAxis,
    yAxis,
    dateTimeOptions,
    gradeOptions,
    gradeOrder,
    password,
  } = parseResult.data

  const validGradeOptions =
    gradeOptions && gradeOptions.length > 0 ? gradeOptions : defaultGradeOptions

  const order =
    gradeOrder && Object.keys(gradeOrder).length > 0 ? gradeOrder : defaultGradeOrder

  // 更新データ作成（any を廃止して明示的な型を使用）
  const updateData: EventUpdatePayload = {
    name,
    description: description || "",
    eventType,
    scheduleTypes,
    gradeOptions: validGradeOptions,
    gradeOrder: order,
    updatedAt: new Date(),
  }

  if (typeof password === "string") {
    const trimmedPassword = password.trim()
    if (trimmedPassword) {
      // 認証情報が何も無いイベントはリンクを知る誰でも編集できるため、
      // 後からパスワードを設定できると第三者が正規利用者を締め出せてしまう。
      // 既にパスワード／トークンがあるイベントでの変更は従来通り許可する。
      const current = authResult.eventSnap.data() || {}
      const hasPassword =
        typeof current.password === "string" && current.password.trim() !== ""
      const hasToken =
        (Array.isArray(current.tokens) &&
          current.tokens.some(
            (t: unknown) => typeof t === "string" && t.trim() !== "",
          )) ||
        (typeof current.token === "string" && current.token.trim() !== "")
      if (!hasPassword && !hasToken) {
        return NextResponse.json(
          {
            error:
              "パスワードやトークンが設定されていないイベントでは、後からパスワードを設定できません（締め出し防止のため）。パスワード付きで使う場合は、作成時に設定してください。",
          },
          { status: 403 },
        )
      }
    }
    updateData.password = trimmedPassword ? await hashPassword(trimmedPassword) : ""
  }

  if (eventType === "recurring") {
    updateData.xAxis = xAxis
    updateData.yAxis = yAxis
    updateData.dateTimeOptions = []
  } else {
    updateData.dateTimeOptions = dateTimeOptions
    updateData.xAxis = []
    updateData.yAxis = []
  }

  try {
    await eventRef.update(updateData)
    return NextResponse.json({ message: "更新しました" })
  } catch (err) {
    console.error("イベント更新エラー:", err)
    return NextResponse.json(
      { error: "更新に失敗しました" },
      { status: 500 },
    )
  }
}
