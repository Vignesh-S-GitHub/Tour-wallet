import { DayPicker } from 'react-day-picker'
import 'react-day-picker/style.css'

export default function CalendarPicker({ selected, onSelect }: { selected: Date; onSelect: (date: Date) => void }) {
  return <DayPicker
    mode="single"
    required
    selected={selected}
    defaultMonth={selected}
    onSelect={onSelect}
    weekStartsOn={1}
    navLayout="around"
    showOutsideDays
    fixedWeeks
    autoFocus
  />
}
