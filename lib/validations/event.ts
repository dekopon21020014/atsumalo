import { z } from "zod";

export const scheduleTypeSchema = z.object({
  id: z.string().trim().min(1, "予定タイプのidが必要です").max(50),
  label: z.string().trim().min(1, "予定タイプのラベルが必要です").max(50),
  color: z.string().max(30),
  isAvailable: z.boolean(),
});

// 軸ラベル・候補日時・所属などの文字列配列用。空文字（空白のみ含む）は弾く。
const labelArraySchema = (max: number, message: string) =>
  z.array(z.string().trim().min(1, "空の項目は設定できません").max(50)).max(max, message);

// REST (/api/events) と MCP (create_event) の両方で使う共通スキーマ。
// describe() の内容は MCP クライアントに提示されるツール定義（JSON Schema）にも反映される。
export const eventSchema = z.object({
  name: z.string().min(1, "イベント名が必要です").max(100, "イベント名は100文字以内で入力してください")
    .describe("Event name"),
  description: z.string().max(2000, "説明は2000文字以内で入力してください").optional().nullable()
    .describe("Event description"),
  eventType: z.enum(["recurring", "onetime"], {
    error: "eventType は 'recurring' または 'onetime' で指定してください",
  }).describe("'recurring' (weekly grid) or 'onetime' (list of candidate date-times)"),
  password: z.string().max(100, "パスワードは100文字以内で入力してください").optional().nullable()
    .describe("Optional password to protect the event"),

  // Arrays
  xAxis: labelArraySchema(100, "xAxisは最大100件までです").optional()
    .describe("Required for recurring: column labels (e.g. days of week)"),
  yAxis: labelArraySchema(100, "yAxisは最大100件までです").optional()
    .describe("Required for recurring: row labels (e.g. periods)"),
  dateTimeOptions: labelArraySchema(100, "候補日時は最大100件までです").optional()
    .describe("Required for onetime: candidate date-time labels"),

  scheduleTypes: z.array(scheduleTypeSchema).min(1).max(20, "スケジュールタイプは最大20件までです")
    .describe("Answer choices. isAvailable must be true only for choices counted as available (e.g. ○); set it to false for △/✕-like choices, otherwise the available count equals the total number of respondents. E.g. [{id:'available',label:'○ (可能)',color:'bg-green-200 text-green-800',isAvailable:true},{id:'maybe',label:'△ (未定)',color:'bg-yellow-200 text-yellow-800',isAvailable:false},{id:'unavailable',label:'✕ (不可)',color:'bg-red-200 text-red-800',isAvailable:false}]"),

  gradeOptions: labelArraySchema(20, "所属/役職オプションは最大20件までです").optional().nullable()
    .describe("Optional custom grade/role options"),
  gradeOrder: z.record(z.string().max(50), z.number().min(0, "優先度は0以上で指定してください").max(1000, "優先度は1000以下で指定してください")).optional().nullable()
    .describe("Optional sort priority per grade"),
}).superRefine((data, ctx) => {
  // isAvailable は「参加可能数」の集計基準。全選択肢が true だと
  // 参加可能数が常に回答者総数になってしまうため、作成・更新時に弾く。
  const availableCount = data.scheduleTypes.filter((t) => t.isAvailable).length;
  if (availableCount === 0) {
    ctx.addIssue({
      code: "custom",
      message: "「参加可能」として設定された予定タイプが必要です",
      path: ["scheduleTypes"],
    });
  } else if (data.scheduleTypes.length > 1 && availableCount === data.scheduleTypes.length) {
    ctx.addIssue({
      code: "custom",
      message: "全ての予定タイプを「参加可能」にすることはできません。△（未定）や✕（不可）など、参加可能として数えない選択肢は「参加可能」をオフにしてください",
      path: ["scheduleTypes"],
    });
  }

  // 重複チェック。軸ラベルが重複すると回答キーが衝突して別セルが連動してしまう。
  const checkDuplicates = (
    values: string[] | null | undefined,
    path: string,
    label: string,
  ) => {
    if (!values) return;
    if (new Set(values).size !== values.length) {
      ctx.addIssue({
        code: "custom",
        message: `${label}に重複した項目があります`,
        path: [path],
      });
    }
  };
  checkDuplicates(data.xAxis, "xAxis", "横軸");
  checkDuplicates(data.yAxis, "yAxis", "縦軸");
  checkDuplicates(data.dateTimeOptions, "dateTimeOptions", "候補日時");
  checkDuplicates(data.gradeOptions, "gradeOptions", "所属/役職オプション");

  // scheduleTypes の id 重複は find 先勝ちで後者が到達不能になるため弾く
  const typeIds = data.scheduleTypes.map((t) => t.id);
  if (new Set(typeIds).size !== typeIds.length) {
    ctx.addIssue({
      code: "custom",
      message: "予定タイプのidが重複しています",
      path: ["scheduleTypes"],
    });
  }

  // gradeOrder のキー数上限と空キー
  if (data.gradeOrder) {
    const keys = Object.keys(data.gradeOrder);
    if (keys.length > 100) {
      ctx.addIssue({
        code: "custom",
        message: "gradeOrderは最大100件までです",
        path: ["gradeOrder"],
      });
    }
    if (keys.some((k) => k.trim() === "")) {
      ctx.addIssue({
        code: "custom",
        message: "gradeOrderに空のキーは設定できません",
        path: ["gradeOrder"],
      });
    }
  }

  if (data.eventType === "recurring") {
    if (!data.xAxis || data.xAxis.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "recurring の場合、xAxis を1件以上指定してください",
        path: ["xAxis"],
      });
    }
    if (!data.yAxis || data.yAxis.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "recurring の場合、yAxis を1件以上指定してください",
        path: ["yAxis"],
      });
    }
    // セルキーは `${x}-${y}` 形式のため、ハイフンを含むラベルの組み合わせで
    // 別セル同士が同じキーになる場合がある（例: x="a-b",y="c" と x="a",y="b-c"）。
    if (data.xAxis && data.yAxis) {
      const seen = new Map<string, string>();
      let collision: string | null = null;
      for (const x of data.xAxis) {
        for (const y of data.yAxis) {
          const key = `${x}-${y}`;
          const pair = `${x} / ${y}`;
          const existing = seen.get(key);
          if (existing !== undefined && existing !== pair) {
            collision = key;
            break;
          }
          seen.set(key, pair);
        }
        if (collision) break;
      }
      if (collision) {
        ctx.addIssue({
          code: "custom",
          message: `軸ラベルの組み合わせでセルが衝突します（"${collision}"）。ハイフンを含むラベルを見直してください`,
          path: ["xAxis"],
        });
      }
    }
  } else {
    if (!data.dateTimeOptions || data.dateTimeOptions.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "onetime の場合、dateTimeOptions を1件以上指定してください",
        path: ["dateTimeOptions"],
      });
    }
  }
});

export type EventInput = z.infer<typeof eventSchema>;
