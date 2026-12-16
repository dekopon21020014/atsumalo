import { NextResponse } from "next/server"
import { db } from "@/lib/firebase"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const CRON_SECRET = process.env.CRON_SECRET

// 1回の実行で処理するイベント数。participants は下の件数ずつ分割して消すため、
// 回答者が多いイベントでもバッチ上限（500件）に当たらない。
const EVENTS_PER_RUN = 50
const PARTICIPANTS_PER_BATCH = 400

export async function GET(request: Request) {
  try {
    if (!CRON_SECRET) {
      console.error("CRON_SECRET is not configured")
      return NextResponse.json(
        { error: "Cron secret is not configured" },
        { status: 500 }
      )
    }

    const authHeader = request.headers.get("authorization")

    if (authHeader !== `Bearer ${CRON_SECRET}`) {
      return NextResponse.json(
        { error: "Unauthorized request" },
        { status: 401 }
      )
    }

    const cutoff = new Date()
    cutoff.setMonth(cutoff.getMonth() - 3)

    // 削除判定は「最後に使われた時刻」基準。updatedAt が無い旧データは
    // createdAt で判定する（作成後に編集・回答があれば updatedAt が入るため、
    // updatedAt 無し＝作成以来未使用とみなせる）。
    const [updatedSnap, createdSnap] = await Promise.all([
      db
        .collection("events")
        .where("updatedAt", "<", cutoff)
        .orderBy("updatedAt")
        .limit(EVENTS_PER_RUN)
        .get(),
      db
        .collection("events")
        .where("createdAt", "<", cutoff)
        .orderBy("createdAt")
        .limit(EVENTS_PER_RUN)
        .get(),
    ])

    const targets = new Map<string, (typeof updatedSnap.docs)[number]>()
    for (const doc of updatedSnap.docs) {
      targets.set(doc.id, doc)
    }
    for (const doc of createdSnap.docs) {
      if (!doc.data().updatedAt) {
        targets.set(doc.id, doc)
      }
    }

    if (targets.size === 0) {
      return NextResponse.json({ deleted: 0, deletedParticipants: 0, failed: 0 })
    }

    let totalDeletedEvents = 0
    let totalDeletedParticipants = 0
    let totalFailed = 0

    for (const eventDoc of targets.values()) {
      try {
        // Firestoreでは親ドキュメントを削除してもサブコレクションは自動削除
        // されないため、participants を400件ずつ分割して先に消す。
        for (;;) {
          const participantsSnap = await eventDoc.ref
            .collection("participants")
            .limit(PARTICIPANTS_PER_BATCH)
            .get()
          if (participantsSnap.empty) break
          const batch = db.batch()
          participantsSnap.docs.forEach((p) => batch.delete(p.ref))
          await batch.commit()
          totalDeletedParticipants += participantsSnap.size
          if (participantsSnap.size < PARTICIPANTS_PER_BATCH) break
        }
        await eventDoc.ref.delete()
        totalDeletedEvents += 1
      } catch (err) {
        // 1イベントの失敗で残りの削除まで止めない
        console.error(`Failed to delete old event ${eventDoc.id}`, err)
        totalFailed += 1
      }
    }

    return NextResponse.json({
      deleted: totalDeletedEvents,
      deletedParticipants: totalDeletedParticipants,
      failed: totalFailed,
    })
  } catch (err) {
    console.error("Failed to delete old events", err)
    return NextResponse.json(
      { error: "Failed to delete old events" },
      { status: 500 }
    )
  }
}
