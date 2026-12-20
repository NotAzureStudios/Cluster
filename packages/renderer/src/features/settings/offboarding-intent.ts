/* Hands a person from a People row to the offboarding form, which opens with them chosen. */
let pending = "";

export function requestOffboarding(userId: string) {
  pending = userId;
  window.location.hash = "people/lifecycle/offboarding";
}

export function takeOffboardingRequest() {
  const userId = pending;
  pending = "";
  return userId;
}
