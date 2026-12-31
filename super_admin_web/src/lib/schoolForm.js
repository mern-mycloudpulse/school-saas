const STATES = 'Andaman and Nicobar Islands,Andhra Pradesh,Arunachal Pradesh,Assam,Bihar,Chandigarh,Chhattisgarh,Dadra and Nagar Haveli and Daman and Diu,Delhi,Goa,Gujarat,Haryana,Himachal Pradesh,Jammu and Kashmir,Jharkhand,Karnataka,Kerala,Ladakh,Lakshadweep,Madhya Pradesh,Maharashtra,Manipur,Meghalaya,Mizoram,Nagaland,Odisha,Puducherry,Punjab,Rajasthan,Sikkim,Tamil Nadu,Telangana,Tripura,Uttar Pradesh,Uttarakhand,West Bengal'.split(',')
const f = (name, label, more) => ({ name, label, half: true, ...more })

export const schoolSections = ({ types, boards }) => [
  { title: 'School', fields: [
    f('name', 'School name', { required: true, half: false }), f('type', 'Type', { type: 'select', options: types, required: true }), ...(boards.length > 1 ? [f('board', 'Board', { type: 'select', options: boards, required: true })] : []),
    f('registrationNumber', 'Registration or affiliation number'), f('website', 'Website'), f('approxStudents', 'Students (about)', { type: 'number' }), f('approxStaff', 'Staff (about)', { type: 'number' }),
  ] },
  { title: 'Contact', fields: [
    f('address', 'Address', { required: true, half: false }), f('city', 'City', { required: true }), f('state', 'State', { type: 'select', options: STATES, required: true }), f('pincode', 'PIN code'),
    f('phone', 'School phone', { type: 'tel', required: true }), f('email', 'School email', { type: 'email', required: true }),
  ] },
  { title: 'Billing', fields: [f('billingName', 'Name on invoices', { hint: 'Leave empty to use the school name' }), f('taxNumber', 'GST number'), f('billingAddress', 'Billing address', { half: false, hint: 'Leave empty to use the school address' })] },
]
export const adminFields = [f('adminName', 'Full name', { required: true }), f('adminDesignation', 'Designation', { placeholder: 'Principal, Director' }), f('adminEmail', 'Email', { type: 'email', required: true, hint: 'The set-password link goes here' }), f('adminPhone', 'Phone', { type: 'tel', required: true })]
/** Flat form values to the shape the API wants. */
export const toSchool = ({ adminName, adminEmail, adminPhone, adminDesignation, ...v }) => ({ ...v, approxStudents: v.approxStudents ?? 0, approxStaff: v.approxStaff ?? 0, admin: { name: adminName, email: adminEmail, phone: adminPhone, designation: adminDesignation } })
