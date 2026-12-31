import { useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Plus, Printer } from 'lucide-react'
import { act, announce, getFile, http, REASON, run, uploadFile } from '../lib/api.js'
import { openForm } from '../lib/overlay.js'
import { useMe } from '../lib/me.js'
import { date, dateTime, money, today, words } from '../lib/format.js'
import { Badge, Button, Card, CopyLink, Facts, Menu, Note, Page, Ready, Tabs } from '../ui/kit.jsx'
import DataTable, { Rows } from '../ui/DataTable.jsx'

const Frame = ({ children, ...rest }) => {
  const { can } = useMe()
  return <Page {...rest}><Tabs items={[['Invoices', '/billing', true], ['Payments', '/billing/payments'], can('billing.view') && ['Credit notes and refunds', '/billing/credit-notes'], can('billing.view') && ['Reconciliation', '/billing/reconciliation']]} />{children}</Page>
}
const schoolField = { name: 'schoolId', label: 'School', type: 'search', required: true, options: { url: '/schools/options', map: (o) => o.schools.map((s) => ({ value: s.id, label: `${s.name} (${s.code})` })) } }
const schoolCell = { label: 'School', wrap: true, render: (x) => <><span className="text-slate-900">{x.school.name}</span><span className="block text-xs text-slate-500">{x.school.code}</span></> }

/** Records money that arrived outside Razorpay. It counts only after someone checks it. */
const recordPayment = (invoice) =>
  openForm({
    title: 'Record a payment', submitLabel: 'Record', initial: invoice ? { amount: invoice.balance } : {}, text: 'It counts only after someone checks it.',
    fields: [
      ...(invoice ? [] : [schoolField]), { name: 'amount', label: 'Amount', type: 'money', required: true, half: true, min: 1 }, { name: 'method', label: 'Method', type: 'select', required: true, half: true, options: [{ value: 'BANK', label: 'Bank transfer or UPI' }, { value: 'CHEQUE', label: 'Cheque' }, { value: 'CASH', label: 'Cash' }] },
      { name: 'reference', label: 'Reference', required: true, half: true, hint: 'UTR, cheque or receipt number' }, { name: 'receivedAt', label: 'Received on', type: 'date', required: true, half: true, value: today() }, { name: 'file', label: 'Proof', type: 'file', hint: 'PDF, PNG or JPG' }, { name: 'note', label: 'Note' },
    ],
    submit: async ({ file, ...v }) => {
      const { data } = await http.post('/payments', { ...v, ...(invoice ? { schoolId: invoice.school.id, invoiceId: invoice.id } : {}) })
      // The payment is saved by now, so a bad file must not look like a failed payment.
      const problem = file && (await uploadFile(`/payments/${data.id}/proof`, file).then(() => null, (e) => e.message))
      return announce(data, problem ? `Payment recorded, but the proof was not saved: ${problem}` : 'Payment recorded')
    },
  })
const paymentActions = (p, can) => [
  p.hasProof && can('billing.view') && ['Open proof', () => getFile(`/payments/${p.id}/proof`, { open: true })],
  p.status === 'PENDING' && can('billing.manage', 'billing.override') && ['Accept', () => act({ title: 'Accept this payment', url: `/payments/${p.id}/verify`, extra: { approve: true }, submitLabel: 'Accept', done: 'Payment accepted', text: 'Check that the money is in the bank first.', fields: [{ name: 'reason', label: can('billing.manage') ? 'Note' : 'Reason', required: !can('billing.manage') }] })],
  p.status === 'PENDING' && can('billing.manage', 'billing.override') && ['Reject', () => act({ title: 'Reject this payment', url: `/payments/${p.id}/verify`, extra: { approve: false }, submitLabel: 'Reject', danger: true, done: 'Payment rejected', fields: [REASON] }), true],
  p.status === 'VERIFIED' && p.method !== 'RAZORPAY' && can('billing.manage') && ['Reverse (bounced)', () => act({ title: 'Reverse this payment', url: `/payments/${p.id}/reverse`, submitLabel: 'Reverse', danger: true, done: 'Payment reversed', text: 'Use this for a bounced cheque or a wrong entry. The invoice opens again.', fields: [REASON] }), true],
]

export function Invoices() {
  const { can } = useMe()
  const navigate = useNavigate()
  const create = () => act({ title: 'New invoice', url: '/invoices', submitLabel: 'Save draft', done: 'Draft saved', after: (d) => navigate(`/billing/invoices/${d.id}`), text: 'For setup, training or other one-time work. Plan invoices are made from the school page.', fields: [
    schoolField, { name: 'type', label: 'Type', type: 'select', required: true, value: 'MANUAL', options: [{ value: 'SETUP', label: 'Setup' }, { value: 'MANUAL', label: 'Other' }] }, { name: 'lines', label: 'Lines (before tax)', type: 'lines', required: true }, { name: 'discount', label: 'Discount', type: 'money', half: true }, { name: 'dueAt', label: 'Due date', type: 'date', endOfDay: true, half: true, hint: 'Empty uses the usual payment term' }] })
  return (
    <Frame title="Billing" actions={can('billing.manage') && <><Button onClick={() => recordPayment()}>Record payment</Button><Button look="primary" icon={Plus} onClick={create}>New invoice</Button></>}>
      <DataTable url="/invoices" search="Search number or school" exportable={can('billing.view')} link={can('billing.view') ? (i) => `/billing/invoices/${i.id}` : undefined} empty="No invoices yet"
        filters={[{ name: 'status', label: 'Status', options: ['DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED', 'WRITTEN_OFF'] }, { name: 'type', label: 'Type', options: ['SUBSCRIPTION', 'RENEWAL', 'UPGRADE', 'ADDON', 'SETUP', 'MANUAL'] }, { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]}
        columns={[{ label: 'Invoice', sort: 'number', render: (i) => <span className="font-medium text-slate-900">{i.number ?? 'Draft'}</span> }, schoolCell, { label: 'Type', render: (i) => words(i.type) }, { label: 'Status', sort: 'status', render: (i) => <Badge value={i.status} /> }, { label: 'Issued', sort: 'issuedAt', render: (i) => date(i.issuedAt) }, { label: 'Due', sort: 'dueAt', render: (i) => date(i.dueAt) }, can('billing.view') && { label: 'Total', sort: 'total', right: true, render: (i) => money(i.total) }, can('billing.view') && { label: 'Balance', right: true, render: (i) => money(i.balance) }]} />
    </Frame>
  )
}

export function InvoiceDetail() {
  const { id } = useParams()
  const { can } = useMe()
  const navigate = useNavigate()
  const query = useQuery({ queryKey: [`/invoices/${id}`] })
  const post = (path, done) => run('post', `/invoices/${id}/${path}`, {}, done)
  const check = async () => {
    const out = await post('check', false)
    if (out) announce({}, out.paid ? 'Payment received' : 'Not paid yet')
  }
  return (
    <Ready query={query}>{(i) => {
      const open = ['ISSUED', 'PARTIAL', 'OVERDUE'].includes(i.status)
      const manage = can('billing.manage')
      const { seller, buyer } = i.parties
      return (
        <Page crumbs={[['Billing', '/billing']]} title={<>{i.number ?? 'Draft invoice'} <Badge value={i.status} /></>} actions={<>
          {i.status === 'DRAFT' && manage && <Button look="primary" onClick={() => post('issue', 'Invoice issued and sent')}>Issue and send</Button>}
          {open && manage && <Button look="primary" onClick={() => recordPayment(i)}>Record payment</Button>}
          {open && manage && i.paymentLinkId && <Button onClick={check}>Check online payment</Button>}
          <Button icon={Printer} onClick={() => window.print()}>Print or save PDF</Button>
          <Menu items={[
            open && manage && !i.paymentLinkUrl && ['Create Razorpay link', () => post('link', 'Payment link created')], open && manage && ['Send reminder', () => post('remind', 'Reminder sent')],
            i.status === 'DRAFT' && !i.apply && manage && ['Delete draft', () => act({ title: 'Delete this draft', method: 'delete', url: `/invoices/${id}`, submitLabel: 'Delete', danger: true, done: 'Draft deleted', after: () => navigate('/billing', { replace: true }), text: 'The draft is removed for good.' }), true],
            !['DRAFT', 'CANCELLED', 'WRITTEN_OFF'].includes(i.status) && i.credited < i.total && can('billing.refund') && ['Credit or refund', () => act({ title: `Credit ${i.number}`, url: `/invoices/${id}/credit`, submitLabel: 'Ask for approval', text: `At most ${money(i.total - i.credited)}. Another person must approve it.`, fields: [{ name: 'amount', label: 'Credit amount', type: 'money', required: true, half: true }, { name: 'refundAmount', label: 'Of which money back', type: 'money', half: true, hint: 'The rest stays as credit for the school' }, REASON] })],
            open && can('billing.refund') && ['Write off', () => act({ title: `Write off ${money(i.balance)}`, url: `/invoices/${id}/write-off`, submitLabel: 'Write off', danger: true, done: 'Invoice written off', text: 'Use this only when the money will never come.', fields: [REASON] }), true]]} />
        </>}>
          {open && i.paymentLinkUrl && <div className="no-print card p-4"><p className="mb-2 text-sm font-medium text-slate-900">Razorpay payment link</p><CopyLink value={i.paymentLinkUrl} /></div>}
          {open && i.razorpayReady && !i.paymentLinkUrl && manage && <div className="no-print"><Note kind="warning">This invoice has no online payment link yet. Try &quot;Create Razorpay link&quot; in the menu. If Razorpay refuses, the message shows why, such as the payment limit of your Razorpay account.</Note></div>}
          {open && !i.razorpayReady && manage && <div className="no-print"><Note kind="warning">Razorpay is not set up, so the school can only pay by bank, cheque or cash.</Note></div>}
          <section className="print-area card p-5 sm:p-8">
            <div className="flex flex-wrap justify-between gap-6">
              <div className="text-sm"><p className="text-lg font-semibold text-slate-900">{seller.name}</p><p className="max-w-xs whitespace-pre-line">{seller.address}</p>{seller.taxNumber && <p>{seller.taxLabel} number: {seller.taxNumber}</p>}</div>
              <div className="text-sm sm:text-right"><p className="text-lg font-semibold text-slate-900">{i.taxRate > 0 ? 'Tax invoice' : 'Invoice'}</p><p>{i.number ?? 'Draft'}</p><p>Date: {date(i.issuedAt ?? i.createdAt)}</p><p>Due: {date(i.dueAt)}</p></div>
            </div>
            <div className="mt-6 text-sm"><p className="text-xs text-slate-500">Bill to</p><p className="font-medium text-slate-900">{buyer.name}</p><p className="max-w-xs">{buyer.address}</p>{buyer.taxNumber && <p>{seller.taxLabel} number: {buyer.taxNumber}</p>}{buyer.placeOfSupply && <p>Place of supply: {buyer.placeOfSupply}</p>}</div>
            {i.periodStart && <p className="mt-4 text-sm">Period: {date(i.periodStart)} to {date(i.periodEnd)}</p>}
            <table className="mt-4 w-full text-sm">
              <thead><tr className="border-b border-slate-300 text-left text-xs text-slate-500"><th className="py-2 font-medium">Description</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
              <tbody>{i.lines.map((l, k) => <tr key={k} className="border-b border-slate-100"><td className="py-2">{l.description}</td><td className="py-2 text-right tabular-nums">{money(l.amount)}</td></tr>)}</tbody>
              <tfoot className="text-right tabular-nums">
                {[['Subtotal', i.subtotal], i.discount > 0 && [`Discount${i.couponCode ? ` (${i.couponCode})` : ''}`, -i.discount], [`${seller.taxLabel} ${i.taxRate}%`, i.tax]].filter(Boolean).map(([l, v]) => <tr key={l}><td className="pt-2">{l}</td><td className="pt-2">{money(v)}</td></tr>)}
                <tr className="text-base font-semibold text-slate-900"><td className="pt-2">Total</td><td className="pt-2">{money(i.total)}</td></tr>
                {i.paid > 0 && <tr><td className="pt-2">Paid</td><td className="pt-2">{money(i.paid)}</td></tr>}{i.credited > 0 && <tr><td className="pt-2">Credited</td><td className="pt-2">{money(i.credited)}</td></tr>}
                {i.status !== 'DRAFT' && <tr className="font-semibold text-slate-900"><td className="pt-2">Balance</td><td className="pt-2">{money(i.balance)}</td></tr>}
              </tfoot>
            </table>
            {seller.bank && <div className="mt-6 text-sm"><p className="text-xs text-slate-500">Bank details</p><p className="whitespace-pre-line">{seller.bank}</p></div>}
          </section>
          <div className="no-print grid gap-4 lg:grid-cols-2">
            <Card title="Payments" pad={false}><Rows rows={i.allocations} empty="No payments yet" columns={[{ label: 'Received', render: (a) => date(a.payment.receivedAt) }, { label: 'Method', render: (a) => words(a.payment.method) }, { label: 'Reference', wrap: true, render: (a) => a.payment.reference }, { label: 'Status', render: (a) => <Badge value={a.payment.status} /> }, { label: 'Amount', right: true, render: (a) => money(a.amount) }]} /></Card>
            <Card title="Credit notes" pad={false}><Rows rows={i.creditNotes} empty="No credit notes" columns={[{ label: 'Number', key: 'number' }, { label: 'Date', render: (c) => date(c.createdAt) }, { label: 'Refund', render: (c) => <Badge value={c.refundStatus} /> }, { label: 'Amount', right: true, render: (c) => money(c.amount) }]} /></Card>
          </div>
          <p className="no-print text-sm">School: <a className="link" href={`/schools/${i.school.id}/billing`} onClick={(e) => { e.preventDefault(); navigate(`/schools/${i.school.id}/billing`) }}>{i.school.name}</a></p>
        </Page>
      )
    }}</Ready>
  )
}

export function Payments() {
  const { can } = useMe()
  return (
    <Frame title="Payments" about="Razorpay payments are checked with Razorpay by themselves. Bank, cheque and cash payments count only after someone accepts them." actions={can('billing.manage') && <Button look="primary" icon={Plus} onClick={() => recordPayment()}>Record payment</Button>}>
      <DataTable url="/payments" search="Search reference or school" exportable={can('billing.view')} empty="No payments yet"
        filters={[{ name: 'status', label: 'Status', options: [['PENDING', 'To check'], 'VERIFIED', 'REJECTED', 'REVERSED'] }, { name: 'method', label: 'Method', options: ['RAZORPAY', 'BANK', 'CHEQUE', 'CASH'] }]}
        columns={[{ label: 'Received', sort: 'receivedAt', render: (p) => date(p.receivedAt) }, schoolCell, { label: 'Method', render: (p) => words(p.method) }, { label: 'Reference', wrap: true, key: 'reference' }, { label: 'Status', sort: 'status', wrap: true, render: (p) => <><Badge value={p.status}>{p.status === 'PENDING' ? 'To check' : undefined}</Badge>{p.rejectionReason && <span className="block text-xs text-slate-500">{p.rejectionReason}</span>}</> }, can('billing.view') && { label: 'Invoices', render: (p) => p.allocations.map((a) => a.invoice.number).join(', ') || '–' }, can('billing.view') && { label: 'Amount', sort: 'amount', right: true, render: (p) => money(p.amount) }, { label: 'Entered by', key: 'recordedBy' }]}
        actions={(p) => paymentActions(p, can)} />
    </Frame>
  )
}

export function CreditNotes() {
  const { can } = useMe()
  const send = (c, razorpay) => act({ title: `Refund ${money(c.refundAmount)}`, url: `/credit-notes/${c.id}/refund`, submitLabel: razorpay ? 'Send through Razorpay' : 'Mark as sent', done: 'Refund recorded', text: razorpay ? 'Razorpay returns the money to the way it was paid. This cannot be undone.' : 'Send the money from your bank first, then enter the reference.', fields: razorpay ? [] : [{ name: 'reference', label: 'Bank reference', required: true }] })
  return (
    <Frame title="Credit notes and refunds" about="Open an invoice to create one. Every credit needs a second person.">
      <DataTable url="/credit-notes" search="Search number" exportable empty="No credit notes yet" filters={[{ name: 'refund', label: 'Refund', options: [['PENDING', 'To send'], ['DONE', 'Sent'], 'FAILED', ['NONE', 'No refund']] }]}
        columns={[{ label: 'Number', key: 'number' }, { label: 'Date', render: (c) => date(c.createdAt) }, { label: 'School', wrap: true, render: (c) => c.invoice.school.name }, { label: 'Invoice', render: (c) => c.invoice.number }, { label: 'Credit', right: true, render: (c) => money(c.amount) }, { label: 'Refund', right: true, render: (c) => money(c.refundAmount) }, { label: 'Refund status', render: (c) => <Badge value={c.refundStatus}>{{ PENDING: 'To send', DONE: 'Sent', NONE: 'No refund' }[c.refundStatus]}</Badge> }, { label: 'Reason', wrap: true, key: 'reason' }, { label: 'Approved by', key: 'approvedBy' }]}
        actions={can('billing.manage') ? (c) => ['PENDING', 'FAILED'].includes(c.refundStatus) ? [['Refund through Razorpay', () => send(c, true)], ['Refunded by bank', () => send(c, false)]] : [] : undefined} />
    </Frame>
  )
}

/** Reads "reference, amount, date" lines pasted from a bank statement. */
const readBank = (text) =>
  text.split(/\r?\n/).filter((l) => l.trim()).map((line, i) => {
    const [reference, amount, day] = line.split(/[,\t]/).map((x) => x.trim())
    if (!reference || !(Number(amount) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error(`Line ${i + 1} is not in the form: reference, amount, 2026-12-31`)
    return { reference, amount: Math.round(Number(amount) * 100), settledAt: `${day}T00:00:00+05:30` }
  })
export function Reconciliation() {
  const { can } = useMe()
  const told = (d) => announce({}, `${d.checked} checked, ${d.MATCHED ?? 0} matched, ${(d.UNMATCHED ?? 0) + (d.MISMATCH ?? 0)} need attention`)
  const bank = () => openForm({ title: 'Check a bank statement', submitLabel: 'Compare', fields: [{ name: 'text', label: 'Paste the lines', type: 'textarea', rows: 8, required: true, placeholder: 'UTR123456, 49990, 2026-12-31', hint: 'One payment per line: reference, amount in rupees, date' }], submit: async (v) => told((await http.post('/reconciliation/bank', { rows: readBank(v.text) })).data) })
  const razorpay = () => openForm({ title: 'Compare with Razorpay', submitLabel: 'Compare', fields: [{ name: 'days', label: 'Last days', type: 'number', min: 1, max: 90, value: 30, required: true }], submit: async (v) => told((await http.post('/reconciliation/razorpay', v)).data) })
  return (
    <Frame title="Reconciliation" about="Compares the money that Razorpay or your bank saw with the payments recorded here." actions={can('billing.manage') && <><Button onClick={bank}>Check bank statement</Button><Button look="primary" onClick={razorpay}>Compare with Razorpay</Button></>}>
      <DataTable url="/reconciliation" empty="Nothing compared yet" filters={[{ name: 'status', label: 'Status', options: ['MATCHED', 'MISMATCH', 'UNMATCHED', 'RESOLVED'] }]}
        extra={(d) => <Card><Facts cols="grid-cols-2 sm:grid-cols-5" items={[['Matched', d.counts.MATCHED ?? 0], ['Different amount', d.counts.MISMATCH ?? 0], ['Not recorded here', d.counts.UNMATCHED ?? 0], ['Resolved', d.counts.RESOLVED ?? 0], ['Recorded here, not seen yet', d.missing]]} /></Card>}
        columns={[{ label: 'Settled', render: (x) => dateTime(x.settledAt) }, { label: 'Source', render: (x) => words(x.source) }, { label: 'Reference', wrap: true, key: 'reference' }, { label: 'Amount', right: true, render: (x) => money(x.amount) }, { label: 'Status', render: (x) => <><Badge value={x.status} /> {x.late && <Badge tone="red">Late</Badge>}</> }, { label: 'Note', wrap: true, render: (x) => x.note ?? '–' }]}
        actions={can('billing.manage') ? (x) => ['MISMATCH', 'UNMATCHED'].includes(x.status) ? [['Mark resolved', () => act({ title: 'Mark as resolved', url: `/reconciliation/${x.id}/resolve`, done: 'Resolved', fields: [{ name: 'note', label: 'What did you find?', type: 'textarea', required: true }] })]] : [] : undefined} />
    </Frame>
  )
}
