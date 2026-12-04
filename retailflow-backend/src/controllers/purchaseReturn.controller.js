import PurchaseReturn from '../models/PurchaseReturn.js'
import Purchase from '../models/Purchase.js'
import { reserveStock } from '../utils/stock.utils.js'
import Supplier from '../models/Supplier.js'
import { ApiError } from '../utils/ApiError.js'
import { ApiResponse } from '../utils/ApiResponse.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { generateBillNumber } from '../utils/billNumber.utils.js'

export const createReturn = asyncHandler(async (req, res) => {
  const { purchaseId, items, refundMode, notes } = req.body
  if (!items?.length) throw new ApiError(400, 'At least one item is required')

  const purchase = await Purchase.findOne({ _id: purchaseId, ownerId: req.scopeOwnerId })
  if (!purchase) throw new ApiError(404, 'Purchase not found')
  // Stock was only ever added on receive() -- returning against anything
  // else would take stock negative for no reason.
  if (purchase.status !== 'received') throw new ApiError(400, 'Can only return items from a received purchase')

  if (!['cash', 'upi', 'credit'].includes(refundMode || 'credit')) throw new ApiError(400, 'Invalid refund mode')

  // Quantities are checked and amounts worked out from the purchase itself, never taken from the client.
  const bought = new Map()
  for (const l of purchase.items) {
    const k = String(l.productId)
    const cur = bought.get(k) || { name: l.name, qty: 0, cost: 0 }
    cur.qty += l.quantity
    cur.cost += l.quantity * l.purchasePrice
    bought.set(k, cur)
  }
  const returned = new Map()
  for (const r of await PurchaseReturn.find({ purchaseId: purchase._id }).lean())
    for (const it of r.items) returned.set(String(it.productId), (returned.get(String(it.productId)) || 0) + it.quantity)

  const clean = []
  const seen = new Set()
  for (const it of items) {
    const key = String(it.productId)
    const qty = Number(it.quantity)
    const line = bought.get(key)
    if (seen.has(key)) throw new ApiError(400, 'Each product can appear only once in a return')
    seen.add(key)
    if (!line) throw new ApiError(400, 'An item in the return is not on this purchase')
    if (!(qty > 0)) throw new ApiError(400, 'Return quantity must be more than 0')
    const left = line.qty - (returned.get(key) || 0)
    if (qty > left + 1e-9) throw new ApiError(400, `Only ${left} of "${line.name || 'this item'}" left to return`)
    clean.push({
      productId: it.productId, name: line.name || it.name, quantity: qty,
      amount: Math.round((line.cost / line.qty) * qty * 100) / 100,
      reason: it.reason ? String(it.reason).slice(0, 200) : undefined,
    })
  }
  const totalAmount = Math.round(clean.reduce((s, i) => s + i.amount, 0) * 100) / 100

  // Goods already sold can't go back to the supplier.
  const releaseStock = await reserveStock(req.scopeOwnerId, clean)
  if (!releaseStock) throw new ApiError(400, 'Not enough stock left to return these quantities')

  const returnNumber = await generateBillNumber(req.scopeOwnerId, 'PRTN')

  let purchaseReturn
  try {
    purchaseReturn = await PurchaseReturn.create({
      ownerId: req.scopeOwnerId,
      purchaseId, items: clean, totalAmount, refundMode,
      staffId: req.user._id,
      returnNumber, notes,
    })
  } catch (err) {
    await releaseStock()
    throw err
  }

  // A credit refund means the supplier reduces what we owe them. Cash/UPI
  // refunds are a separate transaction and don't touch the running balance
  // -- same split saleReturn.controller.js uses for the customer side.
  // Purchase.totalAmount/dueAmount are left as the historical record of what
  // was originally ordered, same as Sale.totalAmount after a sale return.
  if (refundMode === 'credit' && purchase.supplierId) {
    await Supplier.findOneAndUpdate({ _id: purchase.supplierId, ownerId: req.scopeOwnerId }, {
      $inc: { outstandingBalance: -totalAmount }
    })
  }

  res.status(201).json(new ApiResponse(201, purchaseReturn, 'Purchase return processed'))
})

export const getReturns = asyncHandler(async (req, res) => {
  const returns = await PurchaseReturn.find({ ownerId: req.scopeOwnerId })
    .populate('purchaseId', 'poNumber supplierId')
    .sort({ createdAt: -1 }).lean()
  res.json(new ApiResponse(200, returns))
})
