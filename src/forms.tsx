import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Banknote, Check, Clipboard, Cloud, Download, ExternalLink, Eye, EyeOff, ImageUp, Link2, QrCode, Save, Trash2, UsersRound } from 'lucide-react'
import { asset, categories, days, inr, person, today, toCents, uid, type Activity, type Attachment, type Expense, type Person, type Split, type Trip } from './model'
import { ledger, paymentLimit, splitAmount } from './finance'
import { acceptTraveler, attachmentUrl, commit, createTrip, deleteAccount, joinTrip, profileName, readAttachment, resetAccountPassword, setDisplayName, setProfile, setRecoveryCode, sharingCredential, useAccount, useStore } from './store'
import { Avatar, Sheet } from './ui'
import { ChoiceField, DateField, TimeField } from './fields'
import { download } from './exports'
import { qrDownloadName, qrPhotoUrl, readQrPhoto } from './qr-photo'
import { exchangeFromFile, exchangeFromToken, tokenFromLink, type Exchange } from './invitations'
import { hasRoomAccess, isLiveCode } from './live-roster'
import { passwordHint } from './accounts'

export const formValue = (data: FormData, key: string) => String(data.get(key) || '').trim()
const moneyField = { type: 'number', min: 0, max: 999999999.99, step: '.01', inputMode: 'decimal' as const }
export const mapsUrl = (place: string) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place)

export function Form({ children, submit, label, icon, disabled = false, className = '', busyLabel = 'Saving…', danger = false, noValidate = false }: {
  children: ReactNode; submit: (data: FormData) => Promise<void>; label: string; icon?: ReactNode; disabled?: boolean; className?: string;
  busyLabel?: string; danger?: boolean; noValidate?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errorMessage = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (error && noValidate) errorMessage.current?.scrollIntoView({ block: 'nearest' })
  }, [error, noValidate])
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled || busy) return
    setBusy(true); setError('')
    try { await submit(new FormData(event.currentTarget)) }
    catch (cause) { setError(String((cause as { message?: string })?.message || 'Could not save the changes.')) }
    finally { setBusy(false) }
  }
  return <form className={'form ' + className} noValidate={noValidate} onSubmit={onSubmit}>
    {children}
    {error && <p ref={errorMessage} role="alert" className="error">{error}</p>}
    <button className={'button form-submit ' + (danger ? 'danger' : 'primary')} disabled={busy || disabled}>{icon || <Check size={17}/>} {busy ? busyLabel : label}</button>
  </form>
}
const tripCovers = [
  { value: 'ooty-banner', label: 'Ooty hills' },
  { value: 'goa', label: 'Goa coast' },
  { value: 'munnar', label: 'Munnar mountains' },
]
const expenseKinds = [
  { value: 'shared', label: 'Shared · paid by a member' },
  { value: 'fund', label: 'Group fund · paid from advances' },
  { value: 'personal', label: 'Personal · excluded from trip budget' },
]
const paymentMethods = [{ value: 'upi', label: 'UPI' }, { value: 'cash', label: 'Cash' }]

export function TripForm({ trip, done }: { trip?: Trip; done: (id: string) => void }) {
  const name = useStore(state => profileName(state.profile, state.account))
  const profile = useStore(state => state.profile)
  return <div className="form-panel panel"><div className="form-banner" style={{ backgroundImage: 'url(' + asset(trip?.image || 'ooty-banner') + ')' }}/>
  <Form label={trip ? 'Save trip' : 'Create trip'} icon={<Save size={17}/>} submit={async data => {
    const size = Number(data.get('size'))
    const budget = toCents(data.get('budget'))
    const emergency = toCents(data.get('emergency'))
    const contribution = formValue(data, 'contribution') ? toCents(data.get('contribution')) : Math.ceil(budget / Math.max(1, size))
    const name = formValue(data, 'name'), destination = formValue(data, 'destination')
    const start = formValue(data, 'start'), end = formValue(data, 'end')
    if (!name || !destination || !start || !end || end < start || Date.parse(end) - Date.parse(start) > 364 * 86400000) throw new Error('Enter trip details and a date range of up to 365 days.')
    if (![budget, emergency, contribution].every(Number.isSafeInteger) || budget <= 0 || emergency > budget) throw new Error('Enter valid amounts. The emergency reserve must fit within the budget.')
    const value = { name, destination, start, end, budget, emergency, contribution, completed: trip?.completed || false, image: formValue(data, 'image') }
    if (trip) { await commit(trip, { type: 'trip', value }); done(trip.id); return }
    const display = formValue(data, 'display')
    if (!display) throw new Error('Enter your name.')
    const created: Trip = { ...value, id: uid(), owner: profile.id, expenses: [], payments: [], plan: [], members: [{ id: profile.id, name: display }] }
    const travelers = formValue(data, 'travelers').split(',').map(name => name.trim()).filter(Boolean)
    if (travelers.length > 99 || travelers.some(name => name.length > 50)) throw new Error('Enter up to 99 traveler names of at most 50 characters each.')
    if (new Set([display, ...travelers].map(name => name.toLowerCase())).size !== travelers.length + 1) throw new Error('Use a different name for each traveler.')
    if (travelers.length && !formValue(data, 'contribution')) created.contribution = Math.ceil(budget / (travelers.length + 1))
    created.members.push(...travelers.map(name => ({ id: uid(), name })))
    await createTrip(created)
    await setProfile({ name: display })
    done(created.id)
  }}>
    {!trip && <label>Your name<input name="display" required maxLength={50} defaultValue={name} placeholder="Enter your name"/></label>}
    <label>Trip name<input name="name" required maxLength={64} defaultValue={trip?.name} placeholder="Name your trip"/></label>
    <label>Destination<input name="destination" required maxLength={80} defaultValue={trip?.destination} placeholder="City or region"/></label>
    <div className="form-grid"><label>Start date<DateField label="Start date" name="start" initialValue={trip?.start || today()}/></label><label>End date<DateField label="End date" name="end" initialValue={trip?.end || today()}/></label></div>
    <div className="form-grid"><label>Total budget (₹)<input {...moneyField} name="budget" required min=".01" defaultValue={trip ? trip.budget / 100 : undefined} placeholder="Enter an amount"/></label><label>Reserve (₹)<input {...moneyField} name="emergency" defaultValue={trip ? trip.emergency / 100 : 0}/></label></div>
    <div className="form-grid"><label>Per person (₹)<input {...moneyField} name="contribution" aria-describedby="advance-hint" defaultValue={trip ? trip.contribution / 100 : undefined} placeholder={trip ? undefined : 'Auto from budget'}/></label>
    {trip ? <label>Trip cover<ChoiceField label="Trip cover" name="image" options={tripCovers} defaultValue={trip.image}/></label> : <label>Travelers<input type="number" name="size" defaultValue="4" min="1" max="100" required/></label>}</div>
    <p className="hint" id="advance-hint">Planned advance for each traveler.</p>
    {!trip && <label>Other travelers <span className="muted">(optional)</span><textarea name="travelers" maxLength={500} rows={2} placeholder="Enter names separated by commas"/></label>}
    {!trip && <label>Trip cover<ChoiceField label="Trip cover" name="image" options={tripCovers} defaultValue={tripCovers[0].value}/></label>}
  </Form></div>
}

function RecoveryCodeCard({ code, done, buttonText }: { code: string; done: () => void; buttonText: string }) {
  const [copyStatus, setCopyStatus] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <div className="form recovery-card">
    <h2 ref={heading} tabIndex={-1}>Save your recovery code</h2>
    <p className="hint">Save it somewhere private. Each recovery code works once.</p>
    <code className="recovery-code" data-testid="recovery-code">{code}</code>
    <div className="form-actions recovery-actions">
      <button type="button" className="button secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(code); setCopyStatus('Recovery code copied.') }
        catch { setCopyStatus('Select the code to copy it.') }
      }}><Clipboard size={16}/> Copy code</button>
      <button type="button" className="button primary" onClick={done}>{buttonText}</button>
    </div>
    {copyStatus && <p className="hint" role="status">{copyStatus}</p>}
  </div>
}

export function RecoveryCodeForm({ close }: { close: () => void }) {
  const [code, setCode] = useState('')
  return <Sheet title="Password recovery" description="Confirm your password to create a new recovery code." close={close}>
    {code ? <RecoveryCodeCard code={code} done={close} buttonText="Done"/> :
      <Form label="Generate recovery code" submit={async values => setCode(await setRecoveryCode(String(values.get('currentPassword') || '')))}>
        <label>Current password<input name="currentPassword" type="password" required maxLength={128} autoComplete="current-password"/></label>
        <p className="hint">Generating a new code replaces the previous one.</p>
      </Form>}
  </Sheet>
}

function PasswordField({ label, name, newPassword = false }: { label: string; name: string; newPassword?: boolean }) {
  const [visible, setVisible] = useState(false)
  const id = useId()
  const Icon = visible ? EyeOff : Eye
  return <div className="password-group">
    <label htmlFor={id}>{label}</label>
    <div className="password-field">
      <input id={id} name={name} type={visible ? 'text' : 'password'} required autoComplete={newPassword ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false}/>
      <button type="button" className="icon-button" aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()} onClick={() => setVisible(!visible)}><Icon size={17}/></button>
    </div>
  </div>
}

export function DeleteAccountForm({ username, close, done }: { username: string; close: () => void; done: () => void }) {
  const online = useStore(state => state.online)
  return <Sheet title="Delete account" description={'Permanently delete the TourWallet account for ' + username + '.'} close={close}>
    <Form label="Permanently delete account" busyLabel="Deleting account…" icon={<Trash2 size={17}/>} danger noValidate disabled={!online} submit={async data => {
      if (!data.has('confirmDeletion')) throw new Error('Confirm that you understand the account will be deleted.')
      await deleteAccount(String(data.get('currentPassword') || ''))
      done()
    }}>
      <p className="hint">Your sign-in details and recovery code will be erased. All devices will be signed out, shared trips you organize will close, and your account’s saved trips on this device will be removed.</p>
      <p className="hint">Other travelers keep their trip history. Your shared payment QR will be removed.</p>
      {!online && <p className="notice" role="status">Connect to the internet to delete your account.</p>}
      <PasswordField label="Current password" name="currentPassword"/>
      <label className="delete-account-acknowledgment">
        <input type="checkbox" required name="confirmDeletion"/>
        <span>I understand that account deletion is permanent.</span>
      </label>
    </Form>
  </Sheet>
}

export function AccountForm({ done, guest, startRecovery = false }: { done: () => void; guest?: () => void; startRecovery?: boolean }) {
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>(startRecovery ? 'recover' : 'login')
  const [recovery, setRecovery] = useState('')
  const identity = useStore(state => state.account)
  const online = useStore(state => state.online)
  const [username, setUsername] = useState(identity?.username || '')
  const [signupCode, setSignupCode] = useState('')
  const accountNotice = !online ? <p className="notice account-notice" role="status">Connect to the internet to use your account.</p> : undefined
  if (signupCode) return <div className="form-panel panel account-panel">
    <RecoveryCodeCard code={signupCode} done={done} buttonText="Continue to TourWallet"/>
  </div>
  if (mode === 'recover') return <div className="form-panel panel account-panel">
    {recovery ? <RecoveryCodeCard code={recovery} buttonText="Go to sign in" done={() => { setRecovery(''); setMode('login') }}/> : <>
      <Form label="Reset password" busyLabel="Resetting password…" noValidate disabled={!online} submit={async values => {
        const password = String(values.get('password') || '')
        if (!formValue(values, 'recoveryCode')) throw new Error('Enter your recovery code.')
        if (password !== values.get('confirmation')) throw new Error('Enter the same password in both fields.')
        const name = formValue(values, 'username')
        setRecovery(await resetAccountPassword(name, formValue(values, 'recoveryCode'), password))
        setUsername(name)
      }}>
        <h2>Forgot password?</h2>
        <p className="hint">Enter your saved recovery code to reset your password.</p>
        {accountNotice}
        <label>Username<input name="username" required maxLength={32} autoComplete="username" autoCapitalize="none" spellCheck={false} defaultValue={username}/></label>
        <label>Recovery code<input name="recoveryCode" required maxLength={64} autoComplete="off" autoCapitalize="characters" spellCheck={false}/></label>
        <PasswordField label="New password" name="password" newPassword/>
        <p className="hint">{passwordHint}</p>
        <PasswordField label="Confirm password" name="confirmation" newPassword/>
      </Form>
      <div className="account-footer"><button type="button" className="text-button" onClick={() => setMode('login')}>Back to sign in</button></div>
    </>}
  </div>

  return <div className="form-panel panel account-panel">
    <div className="account-intro">
      <span className="tile-icon mint"><Cloud size={22}/></span>
      <div><h2>Use your account on any device</h2><p>Sign in with the same username and password on your phone or computer.</p></div>
    </div>
    <div className="segments join-tabs" role="group" aria-label="Account action">
      <button className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Sign in</button>
      <button className={mode === 'register' ? 'selected' : ''} aria-pressed={mode === 'register'} onClick={() => setMode('register')}>Create account</button>
    </div>
    <Form key={mode} noValidate disabled={!online} label={mode === 'login' ? 'Sign in' : 'Create account'}
      busyLabel={mode === 'login' ? 'Signing in…' : 'Creating account…'} icon={<ArrowRight size={17}/>} submit={async data => {
      const password = String(data.get('password') || '')
      if (mode === 'register' && password !== data.get('confirmation')) throw new Error('Enter the same password in both fields.')
      const code = await useAccount(mode, formValue(data, 'username'), password, formValue(data, 'displayName'))
      if (code) setSignupCode(code)
      else done()
    }}>
      {accountNotice}
      {mode === 'register' && <label>Name<input name="displayName" required maxLength={50} autoComplete="name" placeholder="Name shown in TourWallet"/></label>}
      <label>Username<input name="username" required maxLength={32} autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={event => setUsername(event.target.value)}/></label>
      <PasswordField label="Password" name="password" newPassword={mode === 'register'}/>
      {mode === 'register' && <>
        <p className="hint">{passwordHint}</p>
        <PasswordField label="Confirm password" name="confirmation" newPassword/>
      </>}
      {!guest && <p className="hint">After signing in, you’ll return to the invitation.</p>}
    </Form>
    {(mode === 'login' || guest) && <div className="account-footer">
      {mode === 'login' && <button type="button" className="text-button" onClick={() => setMode('recover')}>Forgot password?</button>}
      {guest && <button type="button" className="button secondary" onClick={guest}>Continue as guest</button>}
    </div>}
  </div>
}

export function DisplayNameForm({ name, close, done }: { name: string; close: () => void; done: () => void }) {
  return <Sheet title="Display name" description="This name appears in your greeting and profile." close={close}>
    <Form label="Save name" submit={async data => { await setDisplayName(formValue(data, 'displayName')); done() }}>
      <label>Name<input name="displayName" required maxLength={50} autoComplete="name" defaultValue={name}/></label>
    </Form>
  </Sheet>
}

export function JoinForm({ token, done, account }: { token: string; done: (id: string, message: string) => void; account: (pending: string) => void }) {
  const name = useStore(state => profileName(state.profile, state.account))
  const signedIn = useStore(state => Boolean(state.account))
  const [exchange, setExchange] = useState<Exchange>()
  const requiresAccount = Boolean(token && !signedIn)
  const [loading, setLoading] = useState(Boolean(token) && !requiresAccount)
  const [loadError, setLoadError] = useState('')
  const [mode, setMode] = useState<'link' | 'file'>('link')
  useEffect(() => {
    if (!token || requiresAccount) return
    let active = true
    setLoading(true)
    setLoadError('')
    void (async () => exchangeFromToken(token, isLiveCode(token) ? await sharingCredential() : undefined))()
      .then(data => { if (active) setExchange(data) })
      .catch(error => { if (active) setLoadError(error.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token, requiresAccount])
  return <div className="form-panel panel">
    <img className="join-art" src={asset('join-board')} alt=""/>
    {requiresAccount ? <div className="form invite-gate">
      <h2>Sign in to join the trip</h2>
      <p>Use your TourWallet account to join. You can reopen this invitation on another device.</p>
      <button className="button primary" onClick={() => account(token)}>Sign in or create an account <ArrowRight size={17}/></button>
    </div> : <>
    {loading && <p className="join-intro" role="status">Opening invitation…</p>}
    {!loading && !exchange && <>
      <p className="join-intro">Open your organizer’s short link, trip code, or invitation file.</p>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      <div className="segments join-tabs" role="group" aria-label="Invitation format">
        <button className={mode === 'link' ? 'selected' : ''} aria-pressed={mode === 'link'} onClick={() => setMode('link')}><Link2 size={16}/> Invite link</button>
        <button className={mode === 'file' ? 'selected' : ''} aria-pressed={mode === 'file'} onClick={() => setMode('file')}><Download size={16}/> Invite file</button>
      </div>
      <Form key={mode} label="Open invitation" icon={<ArrowRight size={17}/>} submit={async fields => {
        if (mode === 'link') {
          const code = tokenFromLink(formValue(fields, 'link'))
          if (!signedIn) { account(code); return }
          setExchange(await exchangeFromToken(code, isLiveCode(code) ? await sharingCredential() : undefined))
        } else {
          const file = fields.get('invitation')
          if (!(file instanceof File) || !file.size) throw new Error('Choose the TourWallet invitation file.')
          setExchange(await exchangeFromFile(file))
        }
      }}>
        {mode === 'link' ? <label>Link or trip code<input name="link" type="text" autoCapitalize="none" spellCheck={false} required placeholder="Paste a link or enter the code"/></label> :
          <label>Invitation or reply file<input name="invitation" type="file" accept=".tourwallet,application/json" required/></label>}
      </Form>
    </>}
    {!loading && exchange && <Form key={exchange.kind} label={exchange.kind === 'invite' ? 'Join trip' : 'Accept traveler'} submit={async fields => {
      if (exchange.kind === 'reply') {
        done(await acceptTraveler(exchange), 'Traveler added to the group.')
        return
      }
      const name = formValue(fields, 'name')
      if (!name) throw new Error('Enter the name you want to use on this trip.')
      const id = await joinTrip(exchange, name)
      await setProfile({ active: id, name })
      done(id, exchange.liveCode ? 'You joined the shared trip.' : 'Trip joined. Send your join reply from Members & Invitations.')
    }}>
      {exchange.kind === 'invite' ? <>
        <div className="invite-preview notice"><Link2 size={20}/><div><b>{exchange.trip.name}</b><p>{exchange.trip.destination} · {person(exchange.trip, exchange.trip.owner)} invited you.</p></div></div>
        <label>Your name<input name="name" required maxLength={50} defaultValue={name} placeholder="Your name in the trip"/></label>
        <p className="hint">{exchange.liveCode ? 'Find this shared trip again in My Trips after signing in on this browser.' :
          'This saves a trip copy in your ' + (signedIn ? 'account' : 'guest workspace') + '. Send your join reply to the organizer so they can add you to their copy.'}</p>
      </> : <p className="notice"><UsersRound size={20}/> Add {exchange.traveler.name} to this trip?</p>}
    </Form>}
    </>}
  </div>
}

export function ShareTripSheet({ data, link, code, close, copy }: { data: Exchange; link: string; code?: string; close: () => void; copy: (value: string) => void }) {
  const invite = data.kind === 'invite'
  return <Sheet title={invite ? 'Share trip invitation' : 'Send join reply'} close={close} description={invite ?
    (code ? 'Travelers sign in or create an account in their browser before joining.' : 'Send this file to give travelers an offline copy of the trip.') :
    'Send this to the organizer. They can open it and add you to their trip.'}>
    <div className="form">
      {code && <label>Trip code<input readOnly value={code} onFocus={event => event.currentTarget.select()}/></label>}
      {link && <input type="text" readOnly value={link} aria-label={invite ? 'Invitation link' : 'Join reply link'} onFocus={event => event.currentTarget.select()}/>}
      {!link && <p className="hint">Go online for a short link, or download the invitation file.</p>}
      <div className="form-actions">
        {code && <button className="button secondary" onClick={() => copy(code)}>Copy code</button>}
        {link && <button className="button primary" onClick={() => copy(link)}><Clipboard size={17}/> Copy link</button>}
        {link && typeof navigator.share === 'function' && <button className="button secondary" onClick={() => void navigator.share({ url: link }).catch(() => {})}><Link2 size={17}/> Share link</button>}
        <button className="button secondary" onClick={() => download(new Blob([JSON.stringify(data)], { type: 'application/json' }), invite ? 'trip-invite.tourwallet' : 'join-reply.tourwallet')}><Download size={17}/> Download file</button>
      </div>
    </div>
  </Sheet>
}

export type Draft = { expense: Expense; selected: string[]; weights: Record<string, string> }
export function ExpenseForm({ trip, existing, initial, next, saved }: { trip: Trip; existing?: Expense; initial?: Draft; next: (draft: Draft) => void; saved: () => void }) {
  const profile = useStore(state => state.profile)
  const actor = profile.id
  const [kind, setKind] = useState(initial?.expense.kind || existing?.kind || 'shared')
  const [payer, setPayer] = useState(initial?.expense.payer || existing?.payer || actor)
  const [receipt, setReceipt] = useState(initial?.expense.receipt || existing?.receipt)
  const editing = initial?.expense || existing
  return <div className="form-panel panel"><div className="form-banner shorter" style={{ backgroundImage: 'url(' + asset('expense-journal', 'webp') + ')' }}/>
  <Form label={kind === 'personal' ? 'Save expense' : 'Choose split'} icon={kind === 'personal' ? <Save size={17}/> : <ArrowRight size={17}/>} submit={async data => {
    const amount = toCents(data.get('amount'))
    const title = formValue(data, 'title')
    if (!Number.isSafeInteger(amount) || amount <= 0 || !title) throw new Error('Enter a title and a positive amount.')
    const file = data.get('receipt') as File
    const newReceipt = await readAttachment(file) || receipt
    const value: Expense = { id: editing?.id || uid(), title, amount, payer, category: formValue(data, 'category') as Expense['category'],
      kind, date: formValue(data, 'date'), notes: formValue(data, 'notes'), receipt: newReceipt, method: editing?.method || 'equal',
      shares: editing?.shares || {}, weights: editing?.weights }
    if (kind === 'personal') {
      value.shares = { [payer]: amount }; value.method = 'equal'; value.weights = undefined
      await commit(trip, { type: 'expense', value }); saved(); return
    }
    next({ expense: value, selected: initial?.selected || (existing ? Object.keys(existing.shares) : trip.members.map(item => item.id)),
      weights: initial?.weights || Object.fromEntries(Object.entries(existing?.weights || existing?.shares || {}).map(([id, n]) => [id, String(n / 100)])) })
  }}>
    <label>Expense title<input name="title" required maxLength={80} defaultValue={editing?.title} placeholder="What did you pay for?"/></label>
    <div className="form-grid"><label>Amount (₹)<input {...moneyField} min=".01" name="amount" required defaultValue={editing ? editing.amount / 100 : undefined} placeholder="0.00"/></label>
    <label>Category<ChoiceField label="Category" name="category" options={categories} defaultValue={editing?.category || categories[0]}/></label></div>
    <label>Expense type<ChoiceField label="Expense type" options={expenseKinds} value={kind} onValueChange={value => setKind(value as Expense['kind'])}/></label>
    <div className="form-grid"><label>{kind === 'fund' ? 'Recorded by' : 'Paid by'}<ChoiceField label={kind === 'fund' ? 'Recorded by' : 'Paid by'} value={payer} onValueChange={setPayer}
      options={trip.members.map(member => ({ value: member.id, label: member.name }))} disabled={actor !== trip.owner}/></label>
    <label>Date<DateField label="Date" name="date" initialValue={editing?.date || today()}/></label></div>
    {kind !== 'personal' && <div className="split-form-hint"><UsersRound size={18}/><span><b>Split With</b><small>{initial?.selected.length ?? (editing ? Object.keys(editing.shares).length : trip.members.length)} travelers selected</small></span></div>}
    <details className="expense-notes" open={editing?.notes ? true : undefined}><summary>Notes (optional)</summary><textarea aria-label="Notes" name="notes" maxLength={500} defaultValue={editing?.notes} rows={2}/></details>
    <label>Receipt <span className="muted">(optional)</span><input type="file" name="receipt" accept="image/png,image/jpeg,image/webp,application/pdf"/></label>
    {receipt && <div className="file-line"><AttachmentButton file={receipt}/><button type="button" className="text-button" onClick={() => setReceipt(undefined)}>Remove receipt</button></div>}
  </Form></div>
}

const splitNames: Record<Split, string> = { equal: 'Equal Split', selected: 'Selected', custom: 'Custom Split', percentage: 'Percentages' }
export function SplitForm({ trip, draft, setDraft, saved }: { trip: Trip; draft: Draft; setDraft: (draft: Draft) => void; saved: () => void }) {
  const { expense, selected, weights } = draft
  const method = expense.method
  const ids = method === 'equal' ? trip.members.map(member => member.id) : selected
  const numeric = Object.fromEntries(ids.map(id => [id, toCents(weights[id] || '')]))
  let preview: Record<string, number> = {}
  try { preview = splitAmount(expense.amount, method, ids, numeric) } catch { /* The form shows input errors on submit. */ }
  return <div className="form-panel panel split-panel">
    <div className="form-banner split-banner" style={{ backgroundImage: 'url(' + asset('split-travelers') + ')' }}/>
    <div className="split-overview"><span>Total expense<strong>{inr(expense.amount)}</strong></span><span>{expense.kind === 'fund' ? 'Paid from' : 'Paid by'}<strong>{expense.kind === 'fund' ? 'Group fund' : person(trip, expense.payer)}</strong></span></div>
    <Form label="Save expense" icon={<Save size={17}/>} submit={async () => {
      const shares = splitAmount(expense.amount, method, ids, numeric)
      await commit(trip, { type: 'expense', value: { ...expense, shares, weights: method === 'custom' || method === 'percentage' ? numeric : undefined } })
      saved()
    }}>
      <div className="segments wrap">{Object.entries(splitNames).map(([key, title]) => <button key={key} type="button" aria-pressed={method === key} className={method === key ? 'selected' : ''} onClick={() => setDraft({ ...draft, expense: { ...expense, method: key as Split } })}>{title}</button>)}</div>
      {method === 'equal' && <p className="notice">Split equally among {ids.length} {ids.length === 1 ? 'member' : 'members'}. {Object.keys(preview).length > 0 && 'Shares are rounded to the nearest paisa.'}</p>}
      <div className="split-rows">{trip.members.map(member => <div className="split-row" key={member.id}><Avatar member={member}/><b>{member.name}</b>
        {method !== 'equal' && <input type="checkbox" aria-label={'Include ' + member.name} checked={selected.includes(member.id)} onChange={event => setDraft({ ...draft, selected: event.target.checked ? [...selected, member.id] : selected.filter(id => id !== member.id) })}/>}
        {ids.includes(member.id) && (method === 'custom' || method === 'percentage')
          ? <input className="split-input" {...moneyField} value={weights[member.id] || ''} placeholder={method === 'custom' ? '₹' : '%'} aria-label={titleForShare(method, member.name)} onChange={event => setDraft({ ...draft, weights: { ...weights, [member.id]: event.target.value } })}/>
          : <span className="split-preview">{inr(preview[member.id] || 0)}</span>}
      </div>)}</div>
    </Form>
  </div>
}
const titleForShare = (method: Split, member: string) => (method === 'custom' ? 'Amount for ' : 'Percentage for ') + member

export function AttachmentButton({ file, label = file.name, fileName = file.name }: { file: Attachment; label?: string; fileName?: string }) {
  const [error, setError] = useState('')
  return <><button type="button" className="button secondary small" onClick={async () => {
    try { const url = await attachmentUrl(file); const response = await fetch(url); if (!response.ok) throw new Error('Attachment unavailable.'); download(await response.blob(), fileName) }
    catch { setError('Could not download attachment.') }
  }}><Download size={16}/>{label}</button>{error && <small role="alert">{error}</small>}</>
}
export function PaymentQr({ file, name, showDownload = true }: { file: Attachment; name: string; showDownload?: boolean }) {
  const url = qrPhotoUrl(file)
  if (!url) return null
  return <div className="payment-qr"><img src={url} alt={'UPI QR for ' + name}/>
    {showDownload && <AttachmentButton file={file} fileName={qrDownloadName(file)} label="Save QR image"/>}
  </div>
}

export function PaymentProfile({ trip, member, close, done }: { trip: Trip; member: Person; close: () => void; done: () => void }) {
  const [selected, setSelected] = useState<Attachment>()
  const [removed, setRemoved] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const latestPhoto = useRef(0)
  const qr = selected || (removed ? undefined : member.qr)
  const room = trip.liveRoster
  const canShare = room?.published && hasRoomAccess(room)
  const selectPhoto = async (file?: File) => {
    if (!file) return
    const selection = ++latestPhoto.current
    setProcessing(true)
    setPhotoError('')
    setSelected(undefined)
    try {
      const image = await readQrPhoto(file)
      if (selection === latestPhoto.current) { setSelected(image); setRemoved(false) }
    } catch (error) {
      if (selection === latestPhoto.current) setPhotoError((error as Error).message)
    } finally {
      if (selection === latestPhoto.current) setProcessing(false)
    }
  }
  return <Sheet title="Payment profile" description="Save the QR image from your UPI app with this trip." close={close}>
    <Form label="Save payment profile" disabled={processing || Boolean(photoError)} submit={async data => {
      const upi = formValue(data, 'upi')
      if (upi && !/^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$/.test(upi)) throw new Error('Enter a UPI ID in the format name@provider.')
      const name = formValue(data, 'name')
      if (!name) throw new Error('Enter your display name.')
      await commit(trip, { type: 'profile', value: { ...member, name, upi, qr } })
      await setProfile({ name })
      done()
    }}>
      <label>Display name<input name="name" required defaultValue={member.name} maxLength={50}/></label>
      <label>UPI ID <span className="muted">(optional)</span><input name="upi" defaultValue={member.upi} placeholder="name@provider" autoCapitalize="none"/></label>
      <label><ImageUp size={17}/> {qr ? 'Replace QR photo' : 'Upload UPI QR'}<input type="file" accept="image/*" name="qr"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void selectPhoto(file) }}/></label>
      {processing && <p role="status" className="hint">Preparing your QR photo…</p>}
      {photoError && <div><p className="error" role="alert">{photoError}</p><button type="button" className="text-button" onClick={() => setPhotoError('')}>Dismiss photo error</button></div>}
      {qr && <>
        <b className="hint">{selected ? 'New QR preview' : 'Saved UPI QR'}</b>
        <PaymentQr file={qr} name={member.name} showDownload={!selected}/>
        <button type="button" className="text-button" disabled={processing} onClick={() => { setSelected(undefined); setRemoved(true); setPhotoError('') }}>Remove QR</button>
      </>}
      <p className="hint">{canShare ? 'Shared trip members can see your saved QR when you’re online.' :
        room?.published && trip.owner !== member.id ? 'This older membership saves payment photos on this device.' :
        'The photo stays with this trip on this device.'}</p>
    </Form>
  </Sheet>
}

export function LocalMemberForm({ trip, close, done }: { trip: Trip; close: () => void; done: () => void }) {
  return <Sheet title="Add Traveler" description={trip.liveRoster?.published ? "Everyone can include this traveler in expenses and settlements." : "Include this traveler in expenses and settlements."} close={close}>
    <Form label="Add traveler" submit={async data => {
      const name = formValue(data, 'name')
      if (!name) throw new Error('Enter the traveler’s name.')
      await commit(trip, { type: 'add_member', value: { id: uid(), name } })
      done()
    }}><label>Traveler name<input name="name" maxLength={50} required autoComplete="off"/></label></Form>
  </Sheet>
}

export type PaymentTarget = { kind: 'advance' | 'settlement'; from: string; to: string }
export function PaySheet({ trip, target, close, done, copy }: { trip: Trip; target: PaymentTarget; close: () => void; done: () => void; copy: (text: string) => void }) {
  const profile = useStore(state => state.profile)
  const actor = profile.id
  const recipient = trip.members.find(item => item.id === target.to)
  const limit = paymentLimit(trip, target.kind, target.from, target.to)
  const [amount, setAmount] = useState(String(limit / 100))
  const opening = target.from === target.to && target.kind === 'advance'
  const [method, setMethod] = useState<'upi' | 'cash'>(target.from === actor && !opening ? 'upi' : 'cash')
  const qr = recipient?.qr && qrPhotoUrl(recipient.qr) ? recipient.qr : undefined
  const numeric = toCents(amount)
  const canOpen = target.from === actor && !opening && !!recipient?.upi && numeric > 0 && numeric <= limit && method === 'upi'
  const upi = canOpen ? 'upi://pay?' + new URLSearchParams({ pa: recipient.upi!, pn: recipient.name, am: (numeric / 100).toFixed(2), cu: 'INR', tn: trip.name + (target.kind === 'advance' ? ' contribution' : ' settlement') }).toString().replaceAll('+', '%20') : ''
  return <Sheet title={opening ? 'Record your contribution' : target.kind === 'advance' ? 'Contribute to trip' : 'Settle a balance'} description={trip.name + ' · ' + trip.members.length + ' members'} close={close}>
    <div className="pay-amount"><span>{limit ? 'Available to pay' : 'Available balance'}</span><strong>{inr(limit)}</strong></div>
    {!opening && <div className="pay-to"><Avatar member={recipient}/><div><small>Pay to {target.kind === 'advance' ? 'organizer' : 'member'}</small><b>{recipient?.name}</b>{recipient?.upi && <small>{recipient.upi}</small>}</div></div>}
    {!opening && target.from === actor && method === 'upi' && (qr && recipient ?
      <><PaymentQr file={qr} name={recipient.name}/><p className="hint">Scan the QR with your UPI app, or save the image and open it from your gallery in the app.</p></> :
      !recipient?.upi && <div className="payment-qr"><QrCode size={36}/><p>No UPI QR uploaded</p></div>)}
    <Form label={opening ? 'Record contribution' : method === 'cash' ? 'Record cash payment' : 'I’ve paid'} submit={async () => {
      if (!Number.isSafeInteger(numeric) || numeric <= 0 || numeric > limit) throw new Error('Enter an amount up to ' + inr(limit) + '.')
      await commit(trip, { type: 'report', value: { ...target, id: uid(), amount: numeric, method: opening ? 'opening' : method,
        status: opening ? 'confirmed' : 'reported', date: today() } })
      done()
    }}>
      {target.from !== actor && <p className="muted">Recording cash received from {person(trip, target.from)}.</p>}
      <label>Amount (₹)<input {...moneyField} min=".01" required value={amount} onChange={event => setAmount(event.target.value)}/></label>
      {!opening && target.from === actor && <label>Payment method<ChoiceField label="Payment method" options={paymentMethods} value={method} onValueChange={value => setMethod(value as 'upi' | 'cash')}/></label>}
      {!opening && target.from === actor && method === 'upi' && <div className="form-actions">
        {canOpen && <a className="button secondary small" href={upi}><ExternalLink size={15}/> Open UPI app</a>}
        {recipient?.upi && <button type="button" className="button secondary small" onClick={() => copy(recipient.upi!)}><Clipboard size={15}/> Copy UPI ID</button>}
      </div>}
      <p className="hint">{opening ? 'This records your own advance in the group-fund ledger.' : 'Payments happen outside TourWallet. The recipient confirms receipt after checking the payment.'}</p>
    </Form>
  </Sheet>
}

export function MeetupForm({ trip, close, done }: { trip: Trip; close: () => void; done: (message: string) => void }) {
  const [removeError, setRemoveError] = useState('')
  const [removing, setRemoving] = useState(false)
  return <Sheet title={trip.meetup ? 'Edit meetup' : 'Pin meetup spot'} close={close}>
    <Form label="Save meetup" disabled={removing} submit={async data => {
      const location = formValue(data, 'location')
      if (!location) throw new Error('Enter the meetup location.')
      await commit(trip, { type: 'meetup', value: { location, time: formValue(data, 'time') || undefined } })
      done('Meetup pinned.')
    }}>
      <label>Meetup location<input name="location" required maxLength={110} defaultValue={trip.meetup?.location} placeholder="Station entrance, hotel lobby…"/></label>
      <label>Meetup time (optional)<TimeField label="Meetup time" name="time" initialValue={trip.meetup?.time || ''} optional/></label>
    </Form>
    {trip.meetup && <button type="button" className="button secondary" disabled={removing} onClick={async () => {
      setRemoving(true)
      setRemoveError('')
      try { await commit(trip, { type: 'meetup', value: null }); done('Meetup removed.') }
      catch (error) { setRemoveError((error as Error).message || 'Could not remove the meetup.') }
      finally { setRemoving(false) }
    }}><Trash2 size={16}/> Remove meetup</button>}
    {removeError && <p className="error" role="alert">{removeError}</p>}
  </Sheet>
}

export function ActivityForm({ trip, current, day, close, done, remove }: { trip: Trip; current?: Activity; day: number; close: () => void; done: () => void; remove: () => void }) {
  return <Sheet title={current ? 'Edit itinerary item' : 'Add itinerary item'} close={close}>
    <Form label="Save itinerary item" submit={async data => {
      const cost = toCents(data.get('cost'))
      const title = formValue(data, 'title')
      if (!title || !Number.isSafeInteger(cost)) throw new Error('Enter an activity and a valid cost.')
      await commit(trip, { type: 'activity', value: { id: current?.id || uid(), title, day: Number(data.get('day')), time: formValue(data, 'time'),
        location: formValue(data, 'location'), cost, details: formValue(data, 'details'), kind: formValue(data, 'kind') as Activity['kind'], done: current?.done || false, image: current?.image } })
      done()
    }}>
      <label>Name<input required name="title" maxLength={80} defaultValue={current?.title}/></label>
      <div className="form-grid"><label>Day<input type="number" min="1" max={days(trip)} required name="day" defaultValue={current?.day || day}/></label><label>Time<TimeField label="Time" name="time" initialValue={current?.time || '09:00'}/></label></div>
      <label>Location<input name="location" maxLength={110} defaultValue={current?.location}/></label>
      <div className="form-grid"><label>Type<ChoiceField label="Type" name="kind" options={['Activity', 'Hotel', 'Transport']} defaultValue={current?.kind || 'Activity'}/></label>
      <label>Estimated cost (₹)<input {...moneyField} name="cost" defaultValue={current ? current.cost / 100 : ''}/></label></div>
      <label>Details<textarea name="details" rows={2} maxLength={500} defaultValue={current?.details}/></label>
    </Form>
    {current && <button type="button" className="button danger small" onClick={remove}><Trash2 size={16}/> Delete item</button>}
  </Sheet>
}
export function GroupBalanceNotice({ trip }: { trip: Trip }) {
  const book = ledger(trip)
  return <div className="notice"><Banknote size={20}/><div><b>Group fund available · {inr(book.fund)}</b><p>Confirmed advances minus expenses paid from the group fund.</p></div></div>
}
