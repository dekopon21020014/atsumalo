/**
 * 参加者ドキュメントを公開用に整形する。
 * editToken は回答者本人だけが知るべき編集用シークレットなので、
 * 一覧・イベント取得のレスポンスには決して含めない。
 */
export function toPublicParticipant(
  id: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const { editToken: _editToken, ...rest } = data
  return { id, ...rest }
}
