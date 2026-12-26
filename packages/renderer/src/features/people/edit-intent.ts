/* "Edit" on a row in Users opens that person with the editor already showing. */
let pending = "";
export const requestEdit = (userId: string) => { pending = userId; };
export function takeEditRequest(userId: string) {
  const wanted = pending === userId;
  if (wanted) pending = "";
  return wanted;
}
