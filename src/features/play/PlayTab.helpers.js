/** Module-level helpers shared by PlayTab (view) and usePlayTab (logic). */

export function playReducer(state, action) {
  switch (action.type) {
    case "SET":
      return { ...state, [action.field]: action.value };
    case "MERGE":
      return { ...state, ...action.payload };
    default:
      return state;
  }
}
