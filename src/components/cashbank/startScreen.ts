// Lets another screen (Expenses) open Cash & Bank straight on its Pay / Receive page.
// Cash & Bank takes the request once, when it opens.
let pending: 'pay' | 'receive' | null = null;
export const requestCashBankScreen = (kind: 'pay' | 'receive') => {
  pending = kind;
};
export const takeCashBankScreen = (): 'pay' | 'receive' | null => {
  const p = pending;
  pending = null;
  return p;
};
