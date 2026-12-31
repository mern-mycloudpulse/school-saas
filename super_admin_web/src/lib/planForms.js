import { act, REASON } from './api.js'
import { date, money } from './format.js'

export const CYCLES = ['MONTHLY', 'QUARTERLY', 'ANNUAL']
const plans = (filter) => ({ url: '/plans', map: (list) => list.filter(filter).map((p) => ({ value: p.id, label: `${p.name} (${money(p.current.monthly)} a month)${p.isCustom ? ', custom' : ''}` })) })
const sellable = (schoolId) => plans((p) => p.status === 'PUBLISHED' && !p.isTrial && (!p.schoolId || p.schoolId === schoolId))
const planField = (schoolId, label = 'Plan') => ({ name: 'planId', label, type: 'select', required: true, options: sellable(schoolId), hint: 'Only published plans are listed' })
const cycle = { name: 'cycle', label: 'Billing cycle', type: 'select', options: CYCLES, required: true, value: 'ANNUAL' }

export const planActions = {
  trial: (s) => act({ title: `Start trial for ${s.name}`, url: `/subscriptions/${s.id}/trial`, submitLabel: 'Start trial', done: 'Trial started', fields: [{ ...planField(s.id, 'What the school can use'), required: false, none: 'Free Trial plan', hint: 'Choose another plan only if this school should try that one' }, { name: 'reason', label: 'Note' }] }),
  extend: (s) => act({ title: 'Extend trial', url: `/subscriptions/${s.id}/extend`, submitLabel: 'Extend', done: 'Trial extended', fields: [{ name: 'days', label: 'Extra days', type: 'number', required: true, min: 1, max: 90 }, REASON] }),
  assign: (s, after) => act({
    title: `Assign a paid plan to ${s.name}`, url: `/subscriptions/${s.id}/assign`, submitLabel: 'Create invoice', done: 'Invoice sent. The plan starts when it is paid.', after,
    text: 'An invoice is sent to the school. The plan starts when it is paid.',
    fields: [planField(s.id), cycle, { name: 'addOnIds', label: 'Add-ons', type: 'many', options: { url: '/addons', map: (l) => l.filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.name} (${money(a.monthly)} a month)` })) } },
      { name: 'couponCode', label: 'Coupon code', half: true }, { name: 'discountPercent', label: 'Discount %', type: 'number', max: 100, half: true, value: 0 },
      { name: 'startAt', label: 'Earlier start date', type: 'date', hint: 'Only to backdate. Needs the Owner\'s approval.' }, { name: 'reason', label: 'Reason', type: 'textarea', hint: 'Needed for a discount or an earlier start' }],
  }),
  upgrade: (s, after) => act({ title: 'Upgrade now', url: `/subscriptions/${s.id}/upgrade`, submitLabel: 'Create invoice', done: 'Invoice sent. The upgrade starts when it is paid.', after, text: 'The school pays only the difference for the days left.', fields: [planField(s.id, 'New plan'), REASON] }),
  downgrade: (s) => act({ title: 'Change plan at the end of the cycle', url: `/subscriptions/${s.id}/downgrade`, submitLabel: 'Schedule change', done: 'Change scheduled', fields: [planField(s.id, 'New plan'), cycle, REASON] }),
  addon: (s, after) => act({ title: 'Sell an add-on', url: `/subscriptions/${s.id}/addon`, submitLabel: 'Create invoice', done: 'Invoice sent. The add-on starts when it is paid.', after, fields: [{ name: 'addOnId', label: 'Add-on', type: 'select', required: true, options: { url: '/addons', map: (l) => l.filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.name} (${money(a.monthly)} a month)` })) } }, { name: 'quantity', label: 'Quantity', type: 'number', min: 1, max: 100, value: 1, required: true }, { name: 'reason', label: 'Note' }] }),
  cancel: (s) => act({ title: `Cancel the subscription of ${s.name}`, url: `/subscriptions/${s.id}/cancel`, submitLabel: 'Cancel subscription', danger: true, done: 'Cancellation saved', text: s.subscription?.status === 'TRIAL' ? 'The trial ends now.' : `The school keeps access until ${date(s.subscription?.periodEnd ?? s.periodEnd)}.`, fields: [REASON] }),
}
