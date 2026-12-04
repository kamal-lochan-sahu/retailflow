import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.REDIS_URL = 'disabled'
const { resolveCredit, creditProblem } = await import('../src/utils/credit.utils.js')
const { reserveStock } = await import('../src/utils/stock.utils.js')
const { default: Product } = await import('../src/models/Product.js')
const { default: Customer } = await import('../src/models/Customer.js')
const { default: Purchase } = await import('../src/models/Purchase.js')
const { default: PurchaseReturn } = await import('../src/models/PurchaseReturn.js')
const { recordPayment } = await import('../src/controllers/udhaar.controller.js')
const { updateCustomer } = await import('../src/controllers/customer.controller.js')
const { createReturn } = await import('../src/controllers/purchaseReturn.controller.js')

const ID = 'a'.repeat(24)
const call = async (fn, req) => {
  let err, body
  await fn({ scopeOwnerId: ID, user: { _id: ID, role: 'cashier' }, params: { id: ID }, ...req },
    { status() { return this }, json(b) { body = b } }, (e) => { err = e })
  return { err, body }
}

test('udhaar needs a customer; limit and block apply to cashier only', () => {
  const c = { name: 'R', creditLimit: 1000, outstandingBalance: 900 }
  assert.ok(creditProblem({ role: 'owner', customer: null, creditAmount: 10 }))
  assert.ok(creditProblem({ role: 'cashier', customer: c, creditAmount: 101 }))
  assert.equal(creditProblem({ role: 'cashier', customer: c, creditAmount: 100 }), null)
  assert.equal(creditProblem({ role: 'manager', customer: c, creditAmount: 5000 }), null)
  assert.equal(creditProblem({ role: 'cashier', customer: { ...c, creditLimit: 0 }, creditAmount: 5000 }), null)
  assert.ok(creditProblem({ role: 'cashier', customer: { ...c, isBlocked: true }, creditAmount: 1 }))
})

test('split payments must add up and cannot be negative', () => {
  assert.equal(resolveCredit({ paymentMode: 'split', totalAmount: 100, payments: [{ mode: 'cash', amount: 60 }, { mode: 'credit', amount: 40 }] }).creditAmount, 40)
  assert.ok(resolveCredit({ paymentMode: 'split', totalAmount: 100, payments: [{ mode: 'cash', amount: 10 }] }).problem)
  assert.ok(resolveCredit({ paymentMode: 'split', totalAmount: 100, payments: [{ mode: 'cash', amount: 150 }, { mode: 'credit', amount: -50 }] }).problem)
})

test('stock reservation is all or nothing', async () => {
  const stock = { p1: 5, p2: 1 }
  Product.updateOne = async (f, u) => {
    if (f.stock && stock[f._id] < f.stock.$gte) return { modifiedCount: 0 }
    stock[f._id] += u.$inc.stock
    return { modifiedCount: 1 }
  }
  assert.equal(await reserveStock(ID, [{ productId: 'p1', quantity: 2 }, { productId: 'p2', quantity: 2 }]), null)
  assert.deepEqual(stock, { p1: 5, p2: 1 })
  const release = await reserveStock(ID, [{ productId: 'p1', quantity: 2 }, { productId: 'p1', quantity: 3 }])
  assert.equal(stock.p1, 0)
  await release()
  assert.equal(stock.p1, 5)
})

test('udhaar payment refuses negative, zero and junk amounts', async () => {
  for (const amount of [-500, 0, 'abc', Infinity]) {
    const { err } = await call(recordPayment, { body: { customerId: ID, amount } })
    assert.equal(err.statusCode, 400, String(amount))
  }
})

test('cashier cannot raise a credit limit, but unchanged values pass', async () => {
  Customer.findOne = () => ({ lean: async () => ({ creditLimit: 500, isBlocked: false }) })
  let saved
  Customer.findOneAndUpdate = async (_, c) => { saved = c; return c }
  assert.equal((await call(updateCustomer, { body: { creditLimit: 99999 } })).err.statusCode, 403)
  assert.equal((await call(updateCustomer, { body: { name: 'N', creditLimit: 500, isBlocked: false } })).err, undefined)
  assert.deepEqual(saved, { name: 'N' })
})

test('purchase return cannot exceed what was bought or use client amounts', async () => {
  Purchase.findOne = async () => ({ _id: ID, status: 'received', items: [{ productId: ID, name: 'Rice', quantity: 10, purchasePrice: 50 }] })
  PurchaseReturn.find = () => ({ lean: async () => [{ items: [{ productId: ID, quantity: 8 }] }] })
  const over = await call(createReturn, { body: { purchaseId: ID, items: [{ productId: ID, quantity: 3, amount: 1 }] } })
  assert.equal(over.err.statusCode, 400)
  const other = await call(createReturn, { body: { purchaseId: ID, items: [{ productId: 'b'.repeat(24), quantity: 1 }] } })
  assert.equal(other.err.statusCode, 400)
})
