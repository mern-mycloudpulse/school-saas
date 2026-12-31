/** The two boxes for choosing a new password. */
export const newPassword = (hint) => [
  { name: 'password', label: 'New password', type: 'password', autoComplete: 'new-password', hint },
  { name: 'again', label: 'Repeat new password', type: 'password', autoComplete: 'new-password' },
]
