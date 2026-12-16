// app/events/[eventId]/components/BestTimeSlots.tsx
'use client'

import { useEffect, useState } from 'react'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { usePathname } from 'next/navigation'
import type { Participant } from './types'
import { use } from 'react'

type Slot = {
  day: string
  period: string
  count: number
  names: string[]
}

type Props = {
  participants: Participant[]
  xAxis: string[]
  yAxis: string[]
  availableOptions: string[]
}

export default function BestTimeSlots({
  participants,
  xAxis,
  yAxis,
  availableOptions,
}: Props) {
  const [bestSlots, setBestSlots] = useState<Slot[]>([])
  const pathname = usePathname()
  const isEnglish = pathname.startsWith('/en')
  // 参加可能者が多い上位3スロットを返す
  useEffect(() => {
    console.log('BestTimeSlots: useEffect')
    console.log('availableOptions', availableOptions)
    const newBestSlots = getBestSlots(participants, xAxis, yAxis, availableOptions)    
    setBestSlots(newBestSlots)
  }, [participants, xAxis, yAxis, availableOptions])

  function getBestSlots(
    participants: Participant[],
    xAxis: string[],
    yAxis: string[],
    availableOptions: string[]
  ): Slot[] {
    const all: Slot[] = []

    for (const day of xAxis) {
      for (const period of yAxis) {
        const key = `${day}-${period}`
        // availableOptions に含まれるステータスを「参加可能」とみなす
        const available = participants.filter(p =>
          availableOptions.includes(p.schedule[key])
        )

        all.push({
          day,
          period,
          count: available.length,
          names: available.map(p => p.name),
        })
      }
    }

    // 参加可能0人のスロットは「おすすめ」として出さない
    return all
      .filter((slot) => slot.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{isEnglish ? 'Recommended Slots' : 'おすすめ時間帯'}</CardTitle>
        <CardDescription>
          {isEnglish
            ? 'Shows times with the most available participants'
            : '参加可能者が多い時間を表示'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {bestSlots.length === 0 ? (
          <div className="text-sm text-muted-foreground text-center">
            {participants.length === 0
              ? isEnglish
                ? 'No participants'
                : '参加者がいません'
              : isEnglish
                ? 'No one is available, so there is no recommended slot.'
                : '参加可能な人がいないため、おすすめの時間帯はありません。'}
          </div>
        ) : (
          <div className="space-y-4">
            {bestSlots.map((slot, i) => (
              <div
                key={i}
                className="p-3 bg-green-50 border border-green-100 rounded"
              >
                <div className="font-medium">
                  {i + 1}. {slot.day} {slot.period}
                </div>
                <div className="text-sm mt-1">
                  {isEnglish ? 'Available' : '参加可能'}: {slot.count}
                  {isEnglish ? '' : '人'}
                </div>
                <div className="text-xs text-muted-foreground">
                  {slot.names.join(', ')}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
