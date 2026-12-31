import { Award, BedDouble, BookOpen, Boxes, BusFront, CalendarCheck, CalendarDays, ChartColumn, ClipboardList, Clock, FileCheck, GraduationCap, House, IndianRupee, Library, LifeBuoy, Megaphone, NotebookPen, ScrollText, Settings, ShieldCheck, UserPlus, Users, Wallet } from 'lucide-react'

/** The order follows the School Admin documents. `always` modules are not part of a plan. */
export const MENU = [
  { key: 'dashboard', path: '/', label: 'Dashboard', icon: House },
  { key: 'admission', path: '/admission', label: 'Admission', icon: UserPlus },
  { key: 'student', path: '/students', label: 'Students', icon: GraduationCap },
  { key: 'staff', path: '/staff', label: 'Teachers and Staff', icon: Users },
  { key: 'academic', path: '/academics', label: 'Academics', icon: BookOpen },
  { key: 'attendance', path: '/attendance', label: 'Attendance', icon: CalendarCheck },
  { key: 'timetable', path: '/timetable', label: 'Timetable', icon: Clock },
  { key: 'fees', path: '/fees', label: 'Fees and Finance', icon: IndianRupee },
  { key: 'exams', path: '/exams', label: 'Exams and Results', icon: FileCheck },
  { key: 'homework', path: '/homework', label: 'Homework', icon: NotebookPen },
  { key: 'parent', path: '/parents', label: 'Parents', icon: ClipboardList },
  { key: 'communication', path: '/communication', label: 'Communication', icon: Megaphone },
  { key: 'hr', path: '/hr', label: 'HR and Payroll', icon: Wallet },
  { key: 'transport', path: '/transport', label: 'Transport', icon: BusFront },
  { key: 'library', path: '/library', label: 'Library', icon: Library },
  { key: 'inventory', path: '/inventory', label: 'Inventory and Assets', icon: Boxes },
  { key: 'hostel', path: '/hostel', label: 'Hostel', icon: BedDouble },
  { key: 'certificates', path: '/certificates', label: 'Certificates', icon: Award },
  { key: 'events', path: '/events', label: 'Events and Calendar', icon: CalendarDays },
  { key: 'reports', path: '/reports', label: 'Reports', icon: ChartColumn },
  { key: 'roles', path: '/roles', label: 'Roles and Permissions', icon: ShieldCheck },
  { key: 'settings', path: '/settings', label: 'School Settings', icon: Settings },
  { key: 'audit', path: '/audit', label: 'Audit Logs', icon: ScrollText, always: true },
  { key: 'support', path: '/support', label: 'Support', icon: LifeBuoy, always: true },
]
