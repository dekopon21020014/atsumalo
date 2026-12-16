// app/events/[eventId]/components/SchedulePage.tsx
'use client'

import React, { useState, useEffect, useMemo, useRef } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Download, UserPlus, PenSquare, BarChart3, Users, Check } from 'lucide-react'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

import { toast } from '@/components/ui/use-toast'
import { Label } from '@/components/ui/label'

import ScheduleForm from './ScheduleForm'
import ParticipantList from './ParticipantList'
import ScheduleSummary from './ScheduleSummary'
import BestTimeSlots from './BestTimeSlots'
import {
  createEmptySchedule,
  buildEventAuthHeaders,
  normalizeSchedule,
  storeParticipantToken,
  type EventAccess,
} from './utils'
import type { Participant, Schedule } from './types'
import { useParams, usePathname } from 'next/navigation'
import { ScheduleType } from './constants'

type Props = {
  xAxis: string[]
  yAxis: string[]
  scheduleTypes: ScheduleType[]
  gradeOptions: string[]
  gradeOrder: { [key: string]: number }
  initialParticipants?: Participant[]
  eventAccess?: EventAccess
}

const sanitizeParticipants = (items: Participant[]) =>
  items.map((p) => ({
    ...p,
    comment: typeof p?.comment === 'string' ? p.comment.trim() : '',
  }))

export default function SchedulePage({
  xAxis,
  yAxis,
  scheduleTypes,
  gradeOptions,
  gradeOrder,
  initialParticipants = [],
  eventAccess,
}: Props) {
  const defaultTypeId = scheduleTypes.find((t) => t.isAvailable)?.id || ''
  const [participants, setParticipants] = useState<Participant[]>(() =>
    sanitizeParticipants(Array.isArray(initialParticipants) ? initialParticipants : []),
  )
  const [availableOptions, setAvailableOptions] = useState<string[]>([])
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('input')
  const [currentName, setCurrentName] = useState('')
  const [currentGrade, setCurrentGrade] = useState('')
  const [currentComment, setCurrentComment] = useState('')
  const [currentSchedule, setCurrentSchedule] = useState<Schedule>(
    () => createEmptySchedule(xAxis, yAxis, defaultTypeId)
  )
  // 編集対象は配列 index ではなく id で持つ（削除で index がずれて他人の回答を上書きしないため）
  const [editingId, setEditingId] = useState<string | null>(null)
  const [filterGrades, setFilterGrades] = useState<string[]>([])
  const [gradeOpts, setGradeOpts] = useState<string[]>(gradeOptions)
  const [gradeOrderMap, setGradeOrderMap] = useState<Record<string, number>>(gradeOrder)
  const { eventId } = useParams()
  const pathname = usePathname()
  const isEnglish = pathname.startsWith('/en')
  const t = {
    export: isEnglish ? 'Export' : 'エクスポート',
    import: isEnglish ? 'Import' : 'インポート',
    importTitle: isEnglish ? 'Import Schedule' : 'スケジュールのインポート',
    importDesc: isEnglish ? 'Load a JSON file.' : 'JSONファイルを読み込みます。',
    cancel: isEnglish ? 'Cancel' : 'キャンセル',
    input: isEnglish ? 'Input' : '入力',
    participants: isEnglish ? 'Participant List' : '回答状況',
    summary: isEnglish ? 'Summary' : '集計結果',
  }

  useEffect(() => {
    const availableIds: string[] = scheduleTypes
      .filter((t) => t.isAvailable)
      .map((t) => t.id)    
    setAvailableOptions(availableIds)
  }, [scheduleTypes])

  // イベント参加者の読み込み
  const authHeaders = useMemo(() => buildEventAuthHeaders(eventAccess), [eventAccess])

  useEffect(() => {
    if (!eventId) return
    const options: RequestInit = {}
    if (Object.keys(authHeaders).length > 0) {
      options.headers = authHeaders
    }
    fetch(`/api/events/${eventId}/participants`, options)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.participants)) {
          setParticipants(
            sanitizeParticipants(
              data.participants.map((p: any) => ({
                ...p,
                comment: typeof p?.comment === 'string' ? p.comment.trim() : '',
              })),
            ),
          )
        }
      })
      .catch((e) => {
        console.error('Failed to load participants', e)
      })
  }, [eventId, authHeaders])

  useEffect(() => {
    setParticipants(
      sanitizeParticipants(Array.isArray(initialParticipants) ? initialParticipants : []),
    )
  }, [initialParticipants])

  useEffect(() => {
    setGradeOpts(gradeOptions)
    setGradeOrderMap(gradeOrder)
  }, [gradeOptions, gradeOrder])

  // 編集開始時（editingId が変わったとき）だけフォームへ読み込む。
  // participants の再取得で入力途中の内容を巻き戻さないよう、
  // participants は依存配列に入れず ref 経由で最新値を読む。
  const participantsRef = useRef(participants)
  participantsRef.current = participants
  const prevEditingIdRef = useRef<string | null>(null)
  useEffect(() => {
    const prevEditingId = prevEditingIdRef.current
    prevEditingIdRef.current = editingId
    if (editingId === null || editingId === prevEditingId) return
    const p = participantsRef.current.find((pt) => pt.id === editingId)
    if (!p) return
    setCurrentName(p.name)
    setCurrentGrade(p.grade || '')
    // 軸・選択肢が変更されていても古いキーが残らないよう現在の軸で再構成する
    setCurrentSchedule(
      normalizeSchedule(
        p.schedule,
        xAxis,
        yAxis,
        scheduleTypes.map((t) => t.id),
        defaultTypeId,
      ),
    )
    setCurrentComment(p.comment ?? '')
    // xAxis/yAxis/scheduleTypes は編集開始時点のものを使う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId])

  const toggleGradeFilter = (g: string) => {
    setFilterGrades(prev => prev.includes(g) ? prev.filter(x=>x!==g) : [...prev, g])
  }

  const [isImporting, setIsImporting] = useState(false)

  // インポートした回答を1件ずつ API へ保存する。
  // 以前はローカル表示だけ差し替えて「完了」と出していたため、リロードで消えていた。
  const handleImport = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 同じファイルを選び直せるよう入力をリセットする
    event.target.value = ''
    if (!file || isImporting) return

    const reader = new FileReader()
    reader.onload = async (e) => {
      let data: unknown
      try {
        data = JSON.parse(e.target?.result as string)
      } catch {
        toast({
          title: isEnglish ? 'Error' : 'エラー',
          description: isEnglish ? 'Invalid file format' : 'ファイル形式が不正です',
          variant: 'destructive',
        })
        return
      }
      if (!Array.isArray(data) || data.length === 0) {
        toast({
          title: isEnglish ? 'Error' : 'エラー',
          description: isEnglish
            ? 'Invalid file format: expected a non-empty array of responses.'
            : 'ファイル形式が不正です（回答の配列が必要です）。',
          variant: 'destructive',
        })
        return
      }

      const validTypeIds = scheduleTypes.map((t) => t.id)
      const toScheduleRecord = (raw: unknown): Record<string, string> | null => {
        if (Array.isArray(raw)) {
          const record: Record<string, string> = {}
          for (const entry of raw) {
            if (
              entry &&
              typeof entry === 'object' &&
              typeof (entry as any).dateTime === 'string' &&
              typeof (entry as any).typeId === 'string'
            ) {
              record[(entry as any).dateTime] = (entry as any).typeId
            }
          }
          return record
        }
        if (raw && typeof raw === 'object') {
          const record: Record<string, string> = {}
          for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof value === 'string') record[key] = value
          }
          return record
        }
        return null
      }

      setIsImporting(true)
      let succeeded = 0
      let failed = 0
      const saved: Participant[] = []
      try {
        for (const item of data) {
          const name =
            item && typeof item === 'object' && typeof (item as any).name === 'string'
              ? (item as any).name.trim()
              : ''
          const grade =
            item && typeof item === 'object' && typeof (item as any).grade === 'string'
              ? (item as any).grade.trim()
              : ''
          const rawSchedule =
            item && typeof item === 'object' ? toScheduleRecord((item as any).schedule) : null
          const comment =
            item && typeof item === 'object' && typeof (item as any).comment === 'string'
              ? (item as any).comment.trim()
              : ''
          if (!name || !grade || !rawSchedule) {
            failed++
            continue
          }
          const schedule = normalizeSchedule(
            rawSchedule,
            xAxis,
            yAxis,
            validTypeIds,
            defaultTypeId,
          )
          try {
            const res = await fetch(`/api/events/${eventId}/participants`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({
                eventId: String(eventId ?? ''),
                name,
                grade,
                gradePriority: gradeOrderMap[grade],
                schedule,
                comment,
              }),
            })
            const result = await res.json().catch(() => ({}))
            if (!res.ok || !result?.id) {
              failed++
              continue
            }
            if (result.editToken) {
              storeParticipantToken(String(eventId ?? ''), result.id, result.editToken)
            }
            saved.push({ id: result.id, name, grade, schedule, comment })
            succeeded++
          } catch {
            failed++
          }
        }
      } finally {
        setIsImporting(false)
      }

      if (saved.length > 0) {
        setParticipants((prev) => [...prev, ...saved])
      }
      setIsDialogOpen(false)
      toast({
        title:
          failed === 0
            ? isEnglish
              ? 'Import complete'
              : 'インポート完了'
            : isEnglish
              ? 'Import finished with errors'
              : 'インポート結果',
        description: isEnglish
          ? `${succeeded} saved, ${failed} failed.`
          : `${succeeded}件を保存しました（失敗 ${failed}件）。`,
        variant: failed > 0 && succeeded === 0 ? 'destructive' : undefined,
      })
    }
    reader.readAsText(file)
  }

  const handleExport = () => {
    const dataStr =
      'data:text/json;charset=utf-8,' +
      encodeURIComponent(JSON.stringify(participants))
    const link = document.createElement('a')
    link.href = dataStr
    link.download = 'lab-schedule.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  // 所属/役職の一覧は、選択肢と回答者の所属の和集合にする。
  // 選択肢から削除・改名された所属の回答者が集計から漏れないようにするため。
  const allGrades = useMemo(() => {
    const grades = [...gradeOpts]
    for (const p of participants) {
      const g = p.grade || ''
      if (!grades.includes(g)) grades.push(g)
    }
    return grades.sort(
      (a, b) => (gradeOrderMap[a] ?? 999) - (gradeOrderMap[b] ?? 999),
    )
  }, [gradeOpts, participants, gradeOrderMap])

  // 所属/役職フィルタリング
  const filteredParticipants =
    filterGrades.length === 0
      ? participants
      : participants.filter((p) => filterGrades.includes(p.grade || ''))

  const addGrade = (name: string, priority: number) => {
    setGradeOrderMap(prev => {
      const updated = { ...prev, [name]: priority }
      setGradeOpts(prevOpts => {
        const next = prevOpts.includes(name) ? prevOpts : [...prevOpts, name]
        return [...next].sort((a, b) => (updated[a] ?? 999) - (updated[b] ?? 999))
      })
      return updated
    })
  }

  return (
    <div className="container mx-auto py-6 px-4 md:px-6">
      <div className="flex flex-wrap justify-between gap-2 mb-4">
        <div className="flex gap-2">
          <Button variant="outline" onClick={handleExport}>
            <Download className="w-4 h-4 mr-1" />
            {t.export}
          </Button>

          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline">
                <UserPlus className="w-4 h-4 mr-1" />
                {t.import}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t.importTitle}</DialogTitle>
                <DialogDescription>{t.importDesc}</DialogDescription>
              </DialogHeader>
              <div className="py-4">
                <Input type="file" accept=".json" onChange={handleImport} disabled={isImporting} />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsDialogOpen(false)}>
                  {t.cancel}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Tabs defaultValue="input" value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="mb-6 grid h-auto w-full grid-cols-3 gap-1 rounded-xl bg-muted/70 p-1">
          <TabsTrigger value="input" className="flex-1 gap-2 rounded-lg py-2.5 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            <PenSquare className="h-4 w-4 mr-2" />
            {t.input}
          </TabsTrigger>
          <TabsTrigger value="participants" className="flex-1 gap-2 rounded-lg py-2.5 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            <Users className="h-4 w-4" />
            {t.participants}
          </TabsTrigger>
          <TabsTrigger value="summary" className="flex-1 gap-2 rounded-lg py-2.5 data-[state=active]:bg-background data-[state=active]:shadow-sm">
            <BarChart3 className="h-4 w-4" />
            {t.summary}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="input">
          <ScheduleForm
            xAxis={xAxis}
            yAxis={yAxis}
            scheduleTypes={scheduleTypes}
            gradeOptions={gradeOpts}
            gradeOrder={gradeOrderMap}
            addGradeOption={addGrade}
            currentName={currentName}
            setCurrentName={setCurrentName}
            currentGrade={currentGrade}
            setCurrentGrade={setCurrentGrade}
            currentComment={currentComment}
            setCurrentComment={setCurrentComment}
            currentSchedule={currentSchedule}
            setCurrentSchedule={setCurrentSchedule}
            participants={participants}
            setParticipants={setParticipants}
            editingId={editingId}
            setEditingId={setEditingId}
            setActiveTab={setActiveTab}
            eventAccess={eventAccess}
          />
        </TabsContent>

        <TabsContent value="participants">
          <ParticipantList
            participants={participants}
            setParticipants={setParticipants}
            setCurrentName={setCurrentName}
            setCurrentGrade={setCurrentGrade}
            setCurrentComment={setCurrentComment}
            setCurrentSchedule={setCurrentSchedule}
            editingId={editingId}
            setEditingId={setEditingId}
            setActiveTab={setActiveTab}
            xAxis={xAxis}
            yAxis={yAxis}
            availableOptions={availableOptions}
            gradeOptions={gradeOpts}
            gradeOrder={gradeOrderMap}
            scheduleTypes={scheduleTypes}
            eventAccess={eventAccess}
          />
        </TabsContent>

        <TabsContent value="summary">
          <div className="mb-4 p-4 bg-gray-50 rounded-lg border">
        <div className="flex items-center justify-between mb-3">
          <Label className="text-sm font-medium">
            {isEnglish ? 'Filter by Affiliation/Role' : '所属/役職で絞り込み'}
          </Label>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFilterGrades(allGrades)}
              className="text-xs"
            >
              {isEnglish ? 'Select All' : '全選択'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFilterGrades([])}
              className="text-xs"
            >
              {isEnglish ? 'Clear Filter' : '絞り込み解除'}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {allGrades.map((g) => {
            const isSelected = filterGrades.includes(g)
            const count = participants.filter((p) => (p.grade || '') === g).length

            return (
              <button
                key={g}
                onClick={() => toggleGradeFilter(g)}
                className={`
            px-3 py-2 rounded-md text-sm font-medium transition-all
            flex items-center gap-2 min-w-[100px] justify-between
            ${
              isSelected
                ? "bg-blue-100 text-blue-800 border-2 border-blue-300"
                : "bg-white text-gray-700 border-2 border-gray-200 hover:border-gray-300"
            }
          `}
              >
                <span>{g || (isEnglish ? 'Not set' : '未設定')}</span>
                <div className="flex items-center gap-1">
                  <span
                    className={`text-xs px-1.5 py-0.5 rounded ${
                      isSelected ? "bg-blue-200 text-blue-900" : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {count}
                  </span>
                  {isSelected && <Check className="h-3 w-3" />}
                </div>
              </button>
            )
          })}
        </div>

        {filterGrades.length > 0 && (
          <div className="mt-3 text-sm text-gray-600">
            {isEnglish
              ? `${filterGrades.length} roles selected (${filteredParticipants.length} participants)`
              : `${filterGrades.length}個の所属/役職を選択中 (${filteredParticipants.length}名が対象)`}
          </div>
        )}
      </div>

          <div className="grid gap-6 md:grid-cols-2">
            <ScheduleSummary
              participants={filteredParticipants}
              xAxis={xAxis}
              yAxis={yAxis}
              availableOptions={availableOptions}
              scheduleTypes={scheduleTypes}
            />
            <BestTimeSlots
              participants={filteredParticipants}
              xAxis={xAxis}
              yAxis={yAxis}
              availableOptions={availableOptions}
            />
          </div>

          <div className="mt-12">
            <h3 className="text-xl font-semibold mb-4">
              {isEnglish
                ? 'Summary by Affiliation/Role (Overall)'
                : '所属/役職別集計（全体表示）'}
            </h3>
            <div className="space-y-8">
              {allGrades.map((g) => {
                const group = participants.filter((p) => (p.grade || '') === g)
                if (group.length === 0) return null
                return (
                  <div key={g || '__unset__'}>
                    <h4 className="text-lg font-medium mb-2">
                      {g || (isEnglish ? 'Not set' : '未設定')} (
                      {isEnglish
                        ? `${group.length} participant${group.length === 1 ? '' : 's'}`
                        : `${group.length}名`}
                      )
                    </h4>
                    <ScheduleSummary
                      participants={group}
                      availableOptions={availableOptions}
                      xAxis={xAxis}
                      yAxis={yAxis}
                      scheduleTypes={scheduleTypes}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        </TabsContent>
      </Tabs>

    </div>
  )
}
