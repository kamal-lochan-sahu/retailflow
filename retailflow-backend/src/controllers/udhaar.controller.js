import mongoose from 'mongoose'
import UdhaarLedger from '../models/UdhaarLedger.js'
import Customer from '../models/Customer.js'
import { ApiError } from '../utils/ApiError.js'
import { ApiResponse } from '../utils/ApiResponse.js'
import { asyncHandler } from '../utils/asyncHandler.js'

export const getCustomerLedger = asyncHandler(async (req, res) => {
  const customer = await Customer.findOne({ _id: req.params.customerId, ownerId: req.scopeOwnerId })
  if (!customer) throw new ApiError(404, 'Customer not found')

  const ledger = await UdhaarLedger.find({ customerId: req.params.customerId })
    .sort({ createdAt: -1 }).populate('saleId','billNumber totalAmount').lean()

  res.json(new ApiResponse(200, {
    customer: { name: customer.name, phone: customer.phone, outstanding: customer.outstandingBalance },
    ledger
  }))
})

export const recordPayment = asyncHandler(async (req, res) => {
  const { customerId, paymentMode, note } = req.body
  const amount = Math.round(Number(req.body.amount) * 100) / 100
  if (!mongoose.isValidObjectId(customerId)) throw new ApiError(400, 'Valid customerId is required')
  if (!(amount > 0) || !Number.isFinite(amount)) throw new ApiError(400, 'Payment amount must be more than 0')

  // One atomic step: two payments at the same moment can't overwrite each other.
  const updated = await Customer.findOneAndUpdate(
    { _id: customerId, ownerId: req.scopeOwnerId, outstandingBalance: { $gte: amount } },
    { $inc: { outstandingBalance: -amount } },
    { new: true }
  )
  if (!updated) {
    if (!await Customer.exists({ _id: customerId, ownerId: req.scopeOwnerId })) throw new ApiError(404, 'Customer not found')
    throw new ApiError(400, 'Payment exceeds outstanding balance')
  }
  const newBalance = updated.outstandingBalance

  await UdhaarLedger.create({
    ownerId: req.scopeOwnerId, customerId,
    type: 'payment',
    amount, balance: newBalance,
    note: note || `Payment received (${paymentMode})`,
    staffId: req.user._id,
    paymentMode
  })

  res.json(new ApiResponse(200, { newBalance }, 'Payment recorded'))
})

export const getUdhaarReport = asyncHandler(async (req, res) => {
  const defaulters = await Customer.find({
    ownerId: req.scopeOwnerId,
    outstandingBalance: { $gt: 0 }
  }).sort({ outstandingBalance: -1 })

  const [agg] = await Customer.aggregate([
    { $match: { ownerId: req.scopeOwnerId, outstandingBalance: { $gt: 0 } } },
    { $group: { _id: null, total: { $sum: '$outstandingBalance' }, count: { $sum: 1 } } }
  ])

  res.json(new ApiResponse(200, {
    customers: defaulters,
    totalOutstanding: agg?.total || 0,
    count: agg?.count || 0,
  }))
})
