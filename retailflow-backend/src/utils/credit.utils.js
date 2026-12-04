// Udhaar and split-payment rules, shared by the live and offline sale paths.
const EXEMPT = new Set(['owner', 'manager'])
const EPS = 0.005

// How much of this bill goes on udhaar. Returns { creditAmount, problem }.
export const resolveCredit = ({ paymentMode, payments, totalAmount }) => {
  if (paymentMode === 'credit') return { creditAmount: totalAmount, problem: null }
  if (paymentMode !== 'split') return { creditAmount: 0, problem: null }
  const list = Array.isArray(payments) ? payments : []
  const bad = !list.length || list.some(p => !(Number(p?.amount) >= 0))
  const paid = list.reduce((s, p) => s + (Number(p?.amount) || 0), 0)
  const creditAmount = list.filter(p => p?.mode === 'credit').reduce((s, p) => s + (Number(p.amount) || 0), 0)
  const problem = bad || Math.abs(paid - totalAmount) > 1 ? `Split payments must add up to the bill total (${totalAmount})` : null
  return { creditAmount, problem }
}

// May this customer take this much more udhaar? creditLimit 0 = no limit set.
// Owner/manager may override; a missing customer can't be overridden by anyone.
export const creditProblem = ({ role, customer, creditAmount }) => {
  if (!(creditAmount > 0)) return null
  if (!customer) return 'Select a customer for an udhaar sale'
  if (EXEMPT.has(role)) return null
  if (customer.isBlocked) return `${customer.name} is blocked for udhaar. Ask a manager.`
  const limit = Number(customer.creditLimit) || 0
  const due = Number(customer.outstandingBalance) || 0
  if (limit > 0 && due + creditAmount > limit + EPS)
    return `Credit limit crossed for ${customer.name}: limit ${limit}, already due ${due}, this bill adds ${creditAmount}. Ask a manager.`
  return null
}
