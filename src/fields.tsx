import { lazy, Suspense, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Select from '@radix-ui/react-select'
import { CalendarDays, Check, ChevronDown, ChevronUp, Clock3, X } from 'lucide-react'
import { dateText, timeText } from './model'

const CalendarPicker = lazy(() => import('./calendar-picker'))

type Option = string | { value: string; label: string }

type ChoiceFieldProps = {
  label: string
  options: readonly Option[]
  name?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  disabled?: boolean
  compact?: boolean
}

export function ChoiceField({ label, options, name, value, defaultValue, onValueChange, disabled, compact }: ChoiceFieldProps) {
  return <Select.Root name={name} value={value} defaultValue={defaultValue} onValueChange={onValueChange} disabled={disabled}>
    <Select.Trigger className={'themed-field choice-field' + (compact ? ' choice-field--compact' : '')} aria-label={label}>
      <Select.Value/>
      <Select.Icon asChild><ChevronDown size={16}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content className="choice-menu" position="popper" sideOffset={6} collisionPadding={12}>
        <Select.ScrollUpButton className="choice-scroll"><ChevronUp size={15}/></Select.ScrollUpButton>
        <Select.Viewport className="choice-options">
          {options.map(option => {
            const item = typeof option === 'string' ? { value: option, label: option } : option
            return <Select.Item className="choice-option" key={item.value} value={item.value}>
              <Select.ItemText>{item.label}</Select.ItemText>
              <Select.ItemIndicator><Check size={16}/></Select.ItemIndicator>
            </Select.Item>
          })}
        </Select.Viewport>
        <Select.ScrollDownButton className="choice-scroll"><ChevronDown size={15}/></Select.ScrollDownButton>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}

type PickerDialogProps = {
  label: string
  valueLabel: string
  icon: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}

function PickerDialog({ label, valueLabel, icon, open, onOpenChange, children }: PickerDialogProps) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Trigger className="themed-field picker-trigger" aria-label={label + ', ' + valueLabel}>
      <span>{valueLabel}</span>{icon}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay picker-overlay"/>
      <Dialog.Content className="picker-dialog" aria-describedby={undefined}>
        <div className="picker-heading">
          <Dialog.Title>{label}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label={'Close ' + label.toLowerCase() + ' picker'}><X size={19}/></Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

type DateTimeProps = { label: string; name: string; initialValue: string }

export function DateField({ label, name, initialValue }: DateTimeProps) {
  const [value, setValue] = useState(initialValue)
  const [open, setOpen] = useState(false)
  return <>
    <input type="hidden" name={name} value={value}/>
    <PickerDialog label={label} valueLabel={dateText(value, { day: 'numeric', month: 'short', year: 'numeric' })}
      icon={<CalendarDays size={16}/>} open={open} onOpenChange={setOpen}>
      <Suspense fallback={<p className="picker-loading" role="status">Opening calendar…</p>}>
        <CalendarPicker selected={new Date(value + 'T12:00:00')} onSelect={date => {
          const year = String(date.getFullYear()).padStart(4, '0')
          const month = String(date.getMonth() + 1).padStart(2, '0')
          const day = String(date.getDate()).padStart(2, '0')
          setValue(year + '-' + month + '-' + day)
          setOpen(false)
        }}/>
      </Suspense>
    </PickerDialog>
  </>
}

export function TimeField({ label, name, initialValue, optional = false }: DateTimeProps & { optional?: boolean }) {
  const [value, setValue] = useState(initialValue)
  const [open, setOpen] = useState(false)
  const [hour, setHour] = useState('')
  const [minute, setMinute] = useState('')
  const valid = /^\d{1,2}$/.test(hour) && /^\d{1,2}$/.test(minute) && Number(hour) < 24 && Number(minute) < 60
  const save = () => {
    if (!valid) return
    setValue(hour.padStart(2, '0') + ':' + minute.padStart(2, '0'))
    setOpen(false)
  }
  return <>
    <input type="hidden" name={name} value={value}/>
    <PickerDialog label={label} valueLabel={value ? timeText(value) : 'Add time'} icon={<Clock3 size={16}/>} open={open} onOpenChange={next => {
      if (next) {
        const [savedHour, savedMinute] = (value || '09:00').split(':')
        setHour(savedHour); setMinute(savedMinute)
      }
      setOpen(next)
    }}>
      <div className="form time-fields" onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); save() }
      }}>
        <div className="form-grid">
          <label>Hour (0–23)<input inputMode="numeric" maxLength={2} value={hour} onChange={event => setHour(event.target.value)}/></label>
          <label>Minute (0–59)<input inputMode="numeric" maxLength={2} value={minute} onChange={event => setMinute(event.target.value)}/></label>
        </div>
        <button type="button" className="button primary" disabled={!valid} onClick={save}>Set time</button>
        {optional && value && <button type="button" className="button secondary" onClick={() => { setValue(''); setOpen(false) }}>Clear time</button>}
      </div>
    </PickerDialog>
  </>
}
