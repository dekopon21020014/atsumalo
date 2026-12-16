"use client"
import type { ScheduleType } from "./constants"

type Props = {
  day: string
  period: string
  value: string
  selected: boolean
  scheduleTypes: ScheduleType[]
  onTap: () => void
}

export default function ScheduleCellMobile({ day, period, value, selected, scheduleTypes, onTap }: Props) {
  // イベントごとの選択肢（props）で引く。constants の固定リストで引くと、
  // 固定リストにない id（例: シンプルプリセットの "maybe"）が未入力表示になる。
  const scheduleType = scheduleTypes.find((t) => t.id === value)

  return (
    <div
      className={
        `
        w-full h-12 flex items-center justify-center rounded border
        ${selected ? "bg-blue-200 border-blue-400" : "border-gray-200"}
        ${scheduleType?.color || ""}
        transition-colors text-xs font-medium text-center
      `
      }
      onClick={onTap}
      data-day={day}
      data-period={period}
    >
      {scheduleType ? (
        scheduleType.label
      ) : (
        <span className="text-gray-400">タップ</span>
      )}
    </div>
  )
}
