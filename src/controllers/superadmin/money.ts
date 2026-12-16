import { Prisma } from "@prisma/client";
import PDFDocument from "pdfkit";
import { prisma, serializable, TOKEN_PRICE_INR, type Tx } from "../../services/platform.service";
import { audit } from "../../services/records";
import { creditTokensInTransaction } from "../../services/token.service";
import { handled } from "../../utils/handled";
import {
  amountOf, DAY, dateOf, EXPORT_LIMIT, fail, found, money, need, oneOf, optionalOf, pageOf, paging, searchTerm, sendCsv, text,
} from "./shared";

const INVOICE_STATUS = ["PAID", "UNPAID", "CANCELLED"] as const;
const RECEIPT_CATEGORIES = ["TOKENS", "FLEET_PLAN", "PROVIDER_SUBSCRIPTION", "OTHER"] as const;
const EXPENSE_TYPES = ["EXPENSE", "BILL"] as const;
const SALES_TYPES = ["REQUEST", "ORDER", "PROGRAMME"] as const;
const PLAIN = new Prisma.Decimal(0);

const round = (value: number) => Math.round(value * 100) / 100;

const settingsRow = (tx: Tx = prisma) => tx.billingSettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default" } });

export const getBillingSettings = handled(async (_req, res) => {
  res.json({ settings: await settingsRow() });
});

export const updateBillingSettings = handled(async (req, res) => {
  const body = req.body || {};
  const data: Prisma.BillingSettingsUpdateInput = { updatedById: req.user!.userId };
  const fields = ["legalName", "address", "email", "phone", "website", "taxId", "bankAccountName", "bankName", "bankAccountNumber", "bankCode"] as const;
  for (const key of fields) if (body[key] !== undefined) data[key] = text(body[key], 600) || null;
  if (body.taxLabel !== undefined) data.taxLabel = need(body.taxLabel, "Tax label", 30);
  if (body.taxRate !== undefined) data.taxRate = money(body.taxRate, "Tax rate", { max: 100 });
  if (body.invoicePrefix !== undefined) {
    const prefix = text(body.invoicePrefix, 10).toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(prefix)) fail(422, "INVALID_PREFIX", "Invoice prefix must be 2 to 10 letters or numbers.");
    data.invoicePrefix = prefix;
  }
  if (body.coinPrices !== undefined) {
    if (!Array.isArray(body.coinPrices) || body.coinPrices.length > 50) fail(422, "INVALID_COIN_PRICES", "Coin prices must be a list of up to 50 items.");
    data.coinPrices = body.coinPrices.map((item: any) => ({
      tokens: money(item?.tokens, "Tokens", { min: 0.01 }),
      price: money(item?.price, "Price"),
      currency: (text(item?.currency, 3) || "INR").toUpperCase(),
    }));
  }
  const settings = await serializable(async (tx) => {
    const before = await settingsRow(tx);
    const after = await tx.billingSettings.update({ where: { id: "default" }, data });
    await audit(tx, { actorId: req.user!.userId, action: "BILLING_SETTINGS_UPDATED", targetType: "BILLING_SETTINGS", targetId: "default", reason: "Updated by super admin", before, after });
    return after;
  });
  res.json({ settings });
});

export function financialYear(date: Date) {
  const local = new Date(date.getTime() + 330 * 60000);
  const year = local.getUTCMonth() >= 3 ? local.getUTCFullYear() : local.getUTCFullYear() - 1;
  return `${String(year).slice(2)}-${String(year + 1).slice(2)}`;
}

export async function tokenTotals(allocatedSince?: Date) {
  const allocatedBy: Prisma.TokenTransactionWhereInput = { type: "CREDIT", source: "ADMIN" };
  const [allocated, spent, refunded, wallets, recent] = await Promise.all([
    prisma.tokenTransaction.aggregate({ where: allocatedBy, _sum: { amount: true } }),
    prisma.tokenTransaction.aggregate({ where: { type: "DEBIT", OR: [{ featureKey: null }, { featureKey: { not: "FAMILY_TOKENS_SENT" } }] }, _sum: { amount: true } }),
    prisma.tokenTransaction.aggregate({ where: { type: "REFUND" }, _sum: { amount: true } }),
    prisma.tokenWallet.aggregate({ _sum: { balance: true } }),
    prisma.tokenTransaction.aggregate({ where: { ...allocatedBy, createdAt: { gte: allocatedSince ?? new Date() } }, _sum: { amount: true } }),
  ]);
  return {
    allocated: allocated._sum.amount || PLAIN,
    consumed: Prisma.Decimal.max(PLAIN, (spent._sum.amount || PLAIN).minus(refunded._sum.amount || PLAIN)),
    available: wallets._sum.balance || PLAIN,
    allocatedSince: recent._sum.amount || PLAIN,
  };
}

async function invoiceStats() {
  const { allocatedSince, ...totals } = await tokenTotals();
  return totals;
}

function invoiceWhere(query: any): Prisma.InvoiceWhereInput {
  const q = searchTerm(query);
  const status = optionalOf(query.status, INVOICE_STATUS);
  return { ...(status ? { status } : {}), ...(q ? { OR: [{ number: q }, { buyerName: q }, { buyerEmail: q }] } : {}) };
}

export const listInvoices = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const where = invoiceWhere(req.query);
  const [rows, total, stats] = await Promise.all([
    prisma.invoice.findMany({ where, skip, take, orderBy: [{ invoiceDate: "desc" }, { sequence: "desc" }] }),
    prisma.invoice.count({ where }),
    invoiceStats(),
  ]);
  res.json({ ...pageOf(rows, total, page, limit), stats });
});

export const exportInvoices = handled(async (req, res) => {
  const rows = await prisma.invoice.findMany({ where: invoiceWhere(req.query), take: EXPORT_LIMIT, orderBy: { invoiceDate: "desc" } });
  sendCsv(res, "invoices", [
    ["Invoice", (row) => row.number], ["Date", (row) => row.invoiceDate], ["Buyer", (row) => row.buyerName], ["Email", (row) => row.buyerEmail],
    ["Buyer type", (row) => row.buyerType], ["Tokens", (row) => row.tokens], ["Amount", (row) => row.amount], ["Tax", (row) => row.taxAmount],
    ["Currency", (row) => row.currency], ["Wallet balance", (row) => row.walletBalance], ["Status", (row) => row.status],
  ], rows);
});

export const createInvoice = handled(async (req, res) => {
  const body = req.body || {};
  const requestId = need(body.requestId, "Request id", 100);
  const buyerType = oneOf(body.buyerType, ["USER", "COMPANY"] as const, "Buyer type");
  const buyerId = need(body.buyerId, buyerType === "USER" ? "User" : "Company", 80);
  const tokens = money(body.tokens, "Number of tokens", { min: 0.01, max: 10000000 });
  const amount = money(body.amount, "Amount paid");
  const currency = (text(body.currency, 3) || "INR").toUpperCase();
  const status = oneOf(body.status, ["PAID", "UNPAID"] as const, "Status", "PAID");
  const invoiceDate = dateOf(body.invoiceDate, "Invoice date", new Date());
  const notes = text(body.notes, 2000) || null;

  const result = await serializable(async (tx) => {
    const done = await tx.invoice.findUnique({ where: { requestId } });
    if (done) return { record: done, duplicate: true };
    const settings = await settingsRow(tx);
    let buyer: { name: string; email: string };
    let walletBalance = PLAIN;
    if (buyerType === "USER") {
      const user = found(await tx.user.findFirst({ where: { id: buyerId, status: { not: "REMOVED" } }, select: { fullName: true, email: true, tokenWallet: { select: { balance: true } } } }), "User");
      buyer = { name: user.fullName, email: user.email };
      walletBalance = user.tokenWallet?.balance ?? PLAIN;
    } else {
      const company = found(await tx.company.findUnique({ where: { id: buyerId } }), "Company");
      buyer = { name: company.name, email: company.email };
      walletBalance = company.tokenBalance;
    }
    const year = financialYear(invoiceDate);
    const last = await tx.invoice.aggregate({ where: { financialYear: year }, _max: { sequence: true } });
    const sequence = (last._max.sequence || 0) + 1;
    const number = `${settings.invoicePrefix}/${year}/${String(sequence).padStart(4, "0")}`;
    const taxRate = Number(settings.taxRate);
    const taxAmount = round(amount - amount / (1 + taxRate / 100));

    if (status === "PAID") {
      if (buyerType === "USER") {
        const wallet = await creditTokensInTransaction(tx, { userId: buyerId, amount: tokens, featureKey: "ADMIN_GRANT", referenceId: requestId, reason: `Invoice ${number}`, source: "ADMIN" });
        walletBalance = wallet.balance;
      } else {
        walletBalance = (await tx.company.update({ where: { id: buyerId }, data: { tokenBalance: { increment: tokens } } })).tokenBalance;
      }
    }

    const record = await tx.invoice.create({
      data: {
        number, financialYear: year, sequence, requestId, invoiceDate, buyerType,
        userId: buyerType === "USER" ? buyerId : null, companyId: buyerType === "COMPANY" ? buyerId : null,
        buyerName: buyer.name, buyerEmail: buyer.email, tokens, amount, taxRate, taxAmount, currency, status, walletBalance, notes,
        business: {
          legalName: settings.legalName, address: settings.address, email: settings.email, phone: settings.phone, taxId: settings.taxId,
          taxLabel: settings.taxLabel, bankAccountName: settings.bankAccountName, bankName: settings.bankName,
          bankAccountNumber: settings.bankAccountNumber, bankCode: settings.bankCode,
        },
        createdById: req.user!.userId,
      },
    });
    if (status === "PAID" && amount > 0) {
      await tx.paymentReceipt.create({ data: { category: "TOKENS", payerName: buyer.name, amount, currency, invoiceId: record.id, companyId: record.companyId, receivedOn: invoiceDate, createdById: req.user!.userId } });
    }
    await audit(tx, { actorId: req.user!.userId, action: "INVOICE_RAISED", targetType: "INVOICE", targetId: record.id, reason: notes || "Raised by super admin", after: { number, amount, tokens, status } });
    return { record, duplicate: false };
  });
  res.status(result.duplicate ? 200 : 201).json(result);
});

export const downloadInvoice = handled(async (req, res) => {
  const invoice = found(await prisma.invoice.findUnique({ where: { id: String(req.params.id) } }), "Invoice");
  const business = (invoice.business || {}) as Record<string, string | null>;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${invoice.number.replace(/\//g, "-")}.pdf"`);
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  doc.pipe(res);
  const figure = (value: Prisma.Decimal | number) => `${invoice.currency} ${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  doc.fontSize(20).text(invoice.status === "CANCELLED" ? "Invoice (cancelled)" : "Invoice");
  doc.moveDown(0.5).fontSize(10);
  for (const line of [business.legalName || "Anandum by Fathom", business.address, business.email, business.phone, business.taxId ? `${business.taxLabel || "Tax"} ID: ${business.taxId}` : null]) {
    if (line) doc.text(line);
  }
  doc.moveDown().text(`Invoice number: ${invoice.number}`).text(`Date: ${invoice.invoiceDate.toISOString().slice(0, 10)}`).text(`Status: ${invoice.status}`);
  doc.moveDown().text("Billed to").text(invoice.buyerName).text(invoice.buyerEmail);
  doc.moveDown().text(`Tokens: ${invoice.tokens.toString()}`);
  doc.text(`Amount before tax: ${figure(invoice.amount.minus(invoice.taxAmount))}`);
  doc.text(`${business.taxLabel || "Tax"} (${invoice.taxRate.toString()}%): ${figure(invoice.taxAmount)}`);
  doc.moveDown(0.5).fontSize(13).text(`Total: ${figure(invoice.amount)}`).fontSize(10);
  if (business.bankAccountNumber) {
    doc.moveDown().text("Bank details");
    for (const line of [business.bankAccountName, business.bankName, `Account: ${business.bankAccountNumber}`, business.bankCode ? `Code: ${business.bankCode}` : null]) {
      if (line) doc.text(line);
    }
  }
  if (invoice.notes) doc.moveDown().text(`Notes: ${invoice.notes}`);
  doc.end();
});

export const listCreditNotes = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const where: Prisma.CreditNoteWhereInput = q ? { OR: [{ number: q }, { reason: q }] } : {};
  const [rows, total] = await Promise.all([
    prisma.creditNote.findMany({ where, skip, take, orderBy: { issuedOn: "desc" } }),
    prisma.creditNote.count({ where }),
  ]);
  res.json(pageOf(rows, total, page, limit));
});

export const createCreditNote = handled(async (req, res) => {
  const invoiceId = need(req.body?.invoiceId, "Invoice", 80);
  const amount = money(req.body?.amount, "Amount", { min: 0.01 });
  const reason = need(req.body?.reason, "Reason", 500);
  const issuedOn = dateOf(req.body?.issuedOn, "Date", new Date());
  const record = await serializable(async (tx) => {
    const invoice = found(await tx.invoice.findUnique({ where: { id: invoiceId } }), "Invoice");
    if (invoice.status !== "PAID") fail(409, "INVOICE_NOT_PAID", "Credit notes can only be raised against a paid invoice.");
    const given = await tx.creditNote.aggregate({ where: { invoiceId }, _sum: { amount: true } });
    if (Number(given._sum.amount || 0) + amount > Number(invoice.amount)) fail(409, "CREDIT_TOO_LARGE", "Credit notes cannot be more than the invoice amount.");
    const count = await tx.creditNote.count();
    const created = await tx.creditNote.create({
      data: { number: `CN/${financialYear(issuedOn)}/${String(count + 1).padStart(4, "0")}`, invoiceId, amount, currency: invoice.currency, reason, issuedOn, createdById: req.user!.userId },
    });
    await audit(tx, { actorId: req.user!.userId, action: "CREDIT_NOTE_RAISED", targetType: "INVOICE", targetId: invoiceId, reason, after: { number: created.number, amount } });
    return created;
  });
  res.status(201).json({ record });
});

function dateRange(query: any) {
  const to = query.to ? new Date(dateOf(query.to, "To date").getTime() + DAY - 1) : new Date();
  const from = query.from ? dateOf(query.from, "From date") : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1));
  if (from > to) fail(422, "INVALID_DATE", "The from date must be before the to date.");
  return { from, to };
}

export const listExpenses = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const type = optionalOf(req.query.type, EXPENSE_TYPES);
  const where: Prisma.ExpenseWhereInput = { ...(type ? { type } : {}), ...(q ? { OR: [{ vendor: q }, { category: q }, { notes: q }] } : {}) };
  const [rows, total] = await Promise.all([
    prisma.expense.findMany({ where, skip, take, orderBy: { spentOn: "desc" } }),
    prisma.expense.count({ where }),
  ]);
  res.json(pageOf(rows, total, page, limit));
});

export const createExpense = handled(async (req, res) => {
  const body = req.body || {};
  const data = {
    type: oneOf(body.type, EXPENSE_TYPES, "Type", "EXPENSE"),
    vendor: need(body.vendor, "Vendor", 200),
    category: need(body.category, "Category", 100),
    amount: money(body.amount, "Amount", { min: 0.01 }),
    taxAmount: amountOf(body.taxAmount, "Tax amount", { optional: true }) ?? 0,
    currency: (text(body.currency, 3) || "INR").toUpperCase(),
    spentOn: dateOf(body.spentOn, "Date", new Date()),
    dueDate: body.dueDate ? dateOf(body.dueDate, "Due date") : null,
    status: oneOf(body.status, ["PAID", "UNPAID"] as const, "Status", "PAID"),
    notes: text(body.notes, 2000) || null,
    createdById: req.user!.userId,
  };
  const record = await prisma.expense.create({ data });
  await audit(prisma, { actorId: req.user!.userId, action: "EXPENSE_RECORDED", targetType: "EXPENSE", targetId: record.id, reason: data.notes || "Recorded by super admin", after: { amount: data.amount, vendor: data.vendor } });
  res.status(201).json({ record });
});

export const listReceipts = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const q = searchTerm(req.query);
  const category = optionalOf(req.query.category, RECEIPT_CATEGORIES);
  const where: Prisma.PaymentReceiptWhereInput = { ...(category ? { category } : {}), ...(q ? { OR: [{ payerName: q }, { reference: q }] } : {}) };
  const [rows, total] = await Promise.all([
    prisma.paymentReceipt.findMany({ where, skip, take, orderBy: { receivedOn: "desc" } }),
    prisma.paymentReceipt.count({ where }),
  ]);
  res.json(pageOf(rows, total, page, limit));
});

export const createReceipt = handled(async (req, res) => {
  const body = req.body || {};
  const invoiceId = text(body.invoiceId, 80) || null;
  const amount = money(body.amount, "Amount", { min: 0.01 });
  const record = await serializable(async (tx) => {
    const invoice = invoiceId ? found(await tx.invoice.findUnique({ where: { id: invoiceId } }), "Invoice") : null;
    if (invoice && invoice.status !== "UNPAID") fail(409, "INVOICE_NOT_UNPAID", `This invoice is already ${invoice.status.toLowerCase()}.`);
    if (invoice && amount !== Number(invoice.amount)) fail(409, "AMOUNT_MISMATCH", "Record the full invoice amount.");
    const created = await tx.paymentReceipt.create({
      data: {
        category: invoice ? "TOKENS" : oneOf(body.category, RECEIPT_CATEGORIES, "Category"),
        payerName: invoice ? invoice.buyerName : need(body.payerName, "Payer", 200),
        amount, currency: invoice ? invoice.currency : (text(body.currency, 3) || "INR").toUpperCase(),
        method: text(body.method, 60) || null, reference: text(body.reference, 120) || null,
        invoiceId, companyId: invoice?.companyId ?? (text(body.companyId, 80) || null),
        receivedOn: dateOf(body.receivedOn, "Date", new Date()), notes: text(body.notes, 2000) || null, createdById: req.user!.userId,
      },
    });
    if (invoice) {
      if (invoice.userId && !(await tx.user.findFirst({ where: { id: invoice.userId, status: { not: "REMOVED" } }, select: { id: true } }))) {
        fail(409, "ACCOUNT_REMOVED", "This account was removed, so tokens cannot be added.");
      }
      let walletBalance = invoice.walletBalance;
      if (invoice.userId) {
        walletBalance = (await creditTokensInTransaction(tx, { userId: invoice.userId, amount: invoice.tokens, featureKey: "ADMIN_GRANT", referenceId: invoice.requestId, reason: `Invoice ${invoice.number}`, source: "ADMIN" })).balance;
      } else if (invoice.companyId) {
        walletBalance = (await tx.company.update({ where: { id: invoice.companyId }, data: { tokenBalance: { increment: invoice.tokens } } })).tokenBalance;
      }
      await tx.invoice.update({ where: { id: invoice.id }, data: { status: "PAID", walletBalance } });
    }
    await audit(tx, { actorId: req.user!.userId, action: "PAYMENT_RECORDED", targetType: invoice ? "INVOICE" : "RECEIPT", targetId: invoice?.id ?? created.id, reason: "Recorded by super admin", after: { amount } });
    return created;
  });
  res.status(201).json({ record });
});

async function salesRows(query: any) {
  const type = optionalOf(query.type, SALES_TYPES);
  const { from, to } = dateRange(query);
  const createdAt = { gte: from, lte: to };
  const wanted = (item: (typeof SALES_TYPES)[number]) => !type || type === item;
  const [proposals, invoices, terms, enrolments] = await Promise.all([
    wanted("REQUEST") ? prisma.proposalRequest.findMany({ where: { createdAt }, take: EXPORT_LIMIT }) : [],
    wanted("ORDER") ? prisma.invoice.findMany({ where: { invoiceDate: createdAt, status: { not: "CANCELLED" } }, take: EXPORT_LIMIT }) : [],
    wanted("ORDER") ? prisma.companyTerm.findMany({ where: { createdAt }, take: EXPORT_LIMIT }) : [],
    wanted("PROGRAMME") ? prisma.programmeEnrolment.findMany({ where: { createdAt, status: { not: "CANCELLED" } }, take: EXPORT_LIMIT }) : [],
  ]);
  const [companies, users, programmes, events] = await Promise.all([
    prisma.company.findMany({ where: { id: { in: terms.map((item) => item.companyId) } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: enrolments.map((item) => item.userId) } }, select: { id: true, fullName: true } }),
    prisma.programme.findMany({ where: { id: { in: enrolments.filter((item) => item.source === "PRACTITIONER").map((item) => item.targetId) } }, select: { id: true, name: true, price: true, currency: true } }),
    prisma.resortEvent.findMany({ where: { id: { in: enrolments.filter((item) => item.source === "RESORT").map((item) => item.targetId) } }, select: { id: true, name: true, price: true, currency: true } }),
  ]);
  const companyName = new Map(companies.map((item) => [item.id, item.name]));
  const userName = new Map(users.map((item) => [item.id, item.fullName]));
  const items = new Map([...programmes, ...events].map((item) => [item.id, item]));
  return [
    ...proposals.map((item) => ({ id: item.id, type: "REQUEST", date: item.createdAt, customer: item.company, item: `${item.plan} plan request`, amount: item.amount, currency: item.currency, status: item.status })),
    ...invoices.map((item) => ({ id: item.id, type: "ORDER", date: item.invoiceDate, customer: item.buyerName, item: `${item.tokens} tokens (${item.number})`, amount: item.amount, currency: item.currency, status: item.status })),
    ...terms.map((item) => ({ id: item.id, type: "ORDER", date: item.createdAt, customer: companyName.get(item.companyId) || "Removed company", item: item.label, amount: item.amount, currency: item.currency, status: item.status })),
    ...enrolments.map((item) => ({ id: item.id, type: "PROGRAMME", date: item.createdAt, customer: userName.get(item.userId) || "Removed user", item: items.get(item.targetId)?.name || "Programme", amount: items.get(item.targetId)?.price ?? null, currency: items.get(item.targetId)?.currency || "INR", status: item.status })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());
}

export const listSales = handled(async (req, res) => {
  const { page, limit, skip, take } = paging(req.query);
  const rows = await salesRows(req.query);
  res.json(pageOf(rows.slice(skip, skip + take), rows.length, page, limit));
});

export const exportSales = handled(async (req, res) => {
  sendCsv(res, "sales", [
    ["Date", (row) => row.date], ["Type", (row) => row.type], ["Customer", (row) => row.customer], ["Item", (row) => row.item],
    ["Amount", (row) => row.amount], ["Currency", (row) => row.currency], ["Status", (row) => row.status],
  ], (await salesRows(req.query)).slice(0, EXPORT_LIMIT));
});

const monthKey = (date: Date) => date.toISOString().slice(0, 7);

function months(from: Date, to: Date) {
  const keys: string[] = [];
  for (let cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1)); cursor <= to && keys.length < 120; cursor.setUTCMonth(cursor.getUTCMonth() + 1)) {
    keys.push(monthKey(cursor));
  }
  return keys;
}

export const monthlySales = handled(async (req, res) => {
  const { from, to } = dateRange(req.query);
  const currency = (text(req.query.currency, 3) || "INR").toUpperCase();
  const [invoices, terms] = await Promise.all([
    prisma.invoice.findMany({ where: { invoiceDate: { gte: from, lte: to }, status: { not: "CANCELLED" }, currency }, select: { invoiceDate: true, amount: true } }),
    prisma.companyTerm.findMany({ where: { createdAt: { gte: from, lte: to }, currency }, select: { createdAt: true, amount: true } }),
  ]);
  const rows = months(from, to).map((month) => {
    const sold = invoices.filter((item) => monthKey(item.invoiceDate) === month);
    const plans = terms.filter((item) => monthKey(item.createdAt) === month);
    const tokenSales = round(sold.reduce((sum, item) => sum + Number(item.amount), 0));
    const planSales = round(plans.reduce((sum, item) => sum + Number(item.amount), 0));
    return { month, orders: sold.length + plans.length, tokenSales, planSales, total: round(tokenSales + planSales) };
  });
  res.json({ currency, rows });
});

export async function revenueSources(from: Date, to: Date, currency = "INR") {
  const [receipts, fees, credits] = await Promise.all([
    prisma.paymentReceipt.groupBy({ by: ["category"], where: { receivedOn: { gte: from, lte: to }, currency }, _sum: { amount: true } }),
    prisma.marketplacePayment.findMany({ where: { status: "RELEASED", releasedAt: { gte: from, lte: to } }, select: { platformAmount: true, tokenRateInr: true } }),
    prisma.creditNote.aggregate({ where: { issuedOn: { gte: from, lte: to }, currency }, _sum: { amount: true } }),
  ]);
  const received = (category: string) => Number(receipts.find((item) => item.category === category)?._sum.amount || 0);
  const providerFees = currency === "INR" ? round(fees.reduce((sum, item) => sum + Number(item.platformAmount) * Number(item.tokenRateInr || TOKEN_PRICE_INR), 0)) : 0;
  return {
    providerFees,
    tokenSales: round(received("TOKENS")),
    fleetPlans: round(received("FLEET_PLAN")),
    providerSubscriptions: round(received("PROVIDER_SUBSCRIPTION")),
    other: round(received("OTHER")),
    creditNotes: round(Number(credits._sum.amount || 0)),
  };
}

async function profitAndLoss(query: any) {
  const { from, to } = dateRange(query);
  const currency = (text(query.currency, 3) || "INR").toUpperCase();
  const [receipts, expenses, credits, invoiceTax] = await Promise.all([
    prisma.paymentReceipt.findMany({ where: { receivedOn: { gte: from, lte: to }, currency }, select: { category: true, amount: true, receivedOn: true } }),
    prisma.expense.findMany({ where: { spentOn: { gte: from, lte: to }, currency }, select: { category: true, amount: true, taxAmount: true, spentOn: true } }),
    prisma.creditNote.findMany({ where: { issuedOn: { gte: from, lte: to }, currency }, select: { amount: true, issuedOn: true } }),
    prisma.invoice.aggregate({ where: { invoiceDate: { gte: from, lte: to }, status: "PAID", currency }, _sum: { taxAmount: true } }),
  ]);
  const total = (rows: { amount: Prisma.Decimal }[]) => round(rows.reduce((sum, item) => sum + Number(item.amount), 0));
  const grouped = (rows: { category: string; amount: Prisma.Decimal }[]) =>
    [...new Set(rows.map((item) => item.category))].map((category) => ({ category, amount: total(rows.filter((item) => item.category === category)) }));
  const byMonth = months(from, to).map((month) => {
    const income = round(total(receipts.filter((item) => monthKey(item.receivedOn) === month)) - total(credits.filter((item) => monthKey(item.issuedOn) === month)));
    const spent = total(expenses.filter((item) => monthKey(item.spentOn) === month));
    return { month, income, expenses: spent, profit: round(income - spent) };
  });
  const income = round(total(receipts) - total(credits));
  const spent = total(expenses);
  return {
    from, to, currency, income, expenses: spent, profit: round(income - spent),
    creditNotes: total(credits),
    incomeByCategory: grouped(receipts),
    expensesByCategory: grouped(expenses),
    tax: {
      collected: round(Number(invoiceTax._sum.taxAmount || 0)),
      paid: round(expenses.reduce((sum, item) => sum + Number(item.taxAmount), 0)),
    },
    months: byMonth,
  };
}

export const getProfitAndLoss = handled(async (req, res) => {
  res.json(await profitAndLoss(req.query));
});

export const exportProfitAndLoss = handled(async (req, res) => {
  const report = await profitAndLoss(req.query);
  sendCsv(res, "profit-and-loss", [
    ["Month", (row) => row.month], ["Income", (row) => row.income], ["Expenses", (row) => row.expenses], ["Profit", (row) => row.profit],
  ], [...report.months, { month: "Total", income: report.income, expenses: report.expenses, profit: report.profit }]);
});
