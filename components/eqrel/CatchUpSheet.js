'use client'
// CatchUpSheet — tick habits from earlier days ("did it last night, forgot to tick").
//  • Kid: yesterday only (until midday) → waits for a parent like any claim.
//  • Parent: up to 7 days back → grade directly (Ihsan / Sah / Not yet).
// Claims are saved on the real day, so streaks & reports update for that day.
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Check, Clock, RotateCcw, Sparkles } from 'lucide-react'
import { getHabitTitle, HABIT_CATEGORIES } from '@/lib/habitTemplates'
import { sessionsOfHabit, SESSION_BY_ID, getSessionLabel } from '@/lib/prayerSession'
import { motion, AnimatePresence } from 'framer-motion'
import { haptic } from '@/lib/feedback'
import { alhamdulillah } from '@/lib/audio'

const L = (lang, ms, en, id, ar) => (lang === 'ms' ? ms : lang === 'id' ? id : lang === 'ar' ? ar : en)
const dayLabel = (d, lang) => {
  if (d.daysAgo === 1) return L(lang, 'Semalam', 'Yesterday', 'Kemarin', 'أمس')
  try {
    return new Date(`${d.dateStr}T12:00:00Z`).toLocaleDateString(lang === 'ms' ? 'ms-MY' : lang === 'id' ? 'id-ID' : lang === 'ar' ? 'ar' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  } catch { return d.dateStr }
}

/** Fetch the catch-up summary (used for the entry button badge). */
export function useCatchUp(childId, refreshKey = 0) {
  const [days, setDays] = useState([])
  const [until, setUntil] = useState(null)
  useEffect(() => {
    if (!childId) return
    let off = false
    fetch(`/api/children/${childId}/catchup`, { credentials: 'include' })
      .then(r => (r.ok ? r.json() : { days: [] })).then(d => { if (!off) { setDays(d.days || []); setUntil(d.kidUntil || null) } }).catch(() => {})
    return () => { off = true }
  }, [childId, refreshKey])
  days.kidUntil = until
  return days
}

export default function CatchUpSheet({ open, onClose, child, lang = 'en', mode = 'parent', onChanged }) {
  const [days, setDays] = useState(null)
  const [until, setUntil] = useState(null)
  const [date, setDate] = useState(null)
  const [rows, setRows] = useState(null)
  const [busy, setBusy] = useState(null)
  const [msg, setMsg] = useState('')
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const loadDays = useCallback(async () => {
    if (!child?.id) return
    const r = await fetch(`/api/children/${child.id}/catchup`, { credentials: 'include' }).catch(() => null)
    const d = r?.ok ? await r.json() : { days: [] }
    // Kid Mode (even on a parent's phone) only ever offers yesterday
    const list = (d.days || []).filter(x => mode !== 'kid' || x.daysAgo === 1)
    setDays(list)
    setUntil(d.kidUntil || null)
    setDate(prev => (prev && list.some(x => x.dateStr === prev)) ? prev : (list[0]?.dateStr || null))
  }, [child?.id, mode])

  const loadRows = useCallback(async () => {
    if (!child?.id || !date) { setRows([]); return }
    const r = await fetch(`/api/children/${child.id}/habits?date=${date}`, { credentials: 'include' }).catch(() => null)
    const d = r?.ok ? await r.json() : { habits: [] }
    const list = []
    for (const h of (d.habits || []).filter(h => !h.locked)) {
      const slots = sessionsOfHabit(h)
      if (slots.length) slots.forEach(sid => {
        const c = h.perPrayerClaims?.[sid]
        list.push({ key: `${h.id}:${sid}`, habit: h, session: sid, status: c?.status || 'pending', rubric: c?.rubric || null })
      })
      else list.push({ key: h.id, habit: h, session: null, status: h.todayStatus || 'pending', rubric: h.rubric || null })
    }
    setRows(list)
  }, [child?.id, date])

  useEffect(() => { if (open) { setMsg(''); loadDays() } }, [open, loadDays])
  useEffect(() => { if (open) loadRows() }, [open, loadRows])

  const act = async (row, kind) => {
    setBusy(row.key + kind); setMsg('')
    try {
      let res
      if (kind === 'undo') {
        const qs = new URLSearchParams({ dateStr: date, ...(row.session ? { session: row.session } : {}) })
        res = await fetch(`/api/habits/${row.habit.id}/claim?${qs}`, { method: 'DELETE', credentials: 'include' })
      } else {
        res = await fetch(`/api/habits/${row.habit.id}/claim`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dateStr: date, ...(row.session ? { session: row.session } : {}), ...(kind === 'claim' ? {} : { rubric: kind }) }),
        })
      }
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setMsg(d?.error || 'Error'); try { haptic.locked() } catch { /* ignore */ } return }
      if (kind === 'claim' || kind === 'sah' || kind === 'ihsan') { try { haptic.success(); alhamdulillah() } catch { /* ignore */ } }
      else { try { haptic.undo() } catch { /* ignore */ } }
      await Promise.all([loadRows(), loadDays()])
      onChanged?.()
    } finally { setBusy(null) }
  }

  if (!open || !mounted) return null
  const cur = (days || []).find(d => d.dateStr === date)
  if (mode === 'kid') {
    return createPortal(
      <KidCatchUpView lang={lang} child={child} day={cur} days={days} rows={rows} until={until} busy={busy} msg={msg} onAct={act} onClose={onClose} />,
      document.body
    )
  }

  return createPortal(
    <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center" data-testid="catchup-sheet">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl flex flex-col max-h-[90dvh]" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}>
        <div className="px-4 pt-4 pb-2 flex items-start justify-between gap-2 border-b border-indigo-50">
          <div className="min-w-0">
            <div className="text-[10px] font-black uppercase tracking-wider text-indigo-600">🌙 {L(lang, 'Kemas kini hari sebelum', 'Update earlier days', 'Perbarui hari sebelumnya', 'تحديث الأيام السابقة')}</div>
            <div className="font-extrabold text-eq-ink leading-tight">
              {mode === 'kid'
                ? L(lang, 'Dah buat semalam tapi lupa tanda?', 'Did it yesterday but forgot to tick?', 'Sudah dilakukan kemarin tapi lupa centang?', 'فعلتها أمس ونسيت؟')
                : L(lang, `Habit ${child?.nickname} hari sebelum`, `${child?.nickname}'s earlier days`, `Hari sebelumnya ${child?.nickname}`, `أيام ${child?.nickname} السابقة`)}
            </div>
            <div className="text-[10px] text-eq-ink/50 mt-0.5">
              {mode === 'kid'
                ? L(lang, `Boleh tanda semalam sehingga Maghrib${until ? ` (${until})` : ''}. Ibu/Ayah akan sahkan.`, `You can tick yesterday until Maghrib${until ? ` (${until})` : ''}. A parent will check it.`, `Bisa centang kemarin sampai Maghrib${until ? ` (${until})` : ''}.`, `يمكنك حتى المغرب${until ? ` (${until})` : ''}.`)
                : L(lang, 'Sehingga 7 hari ke belakang. Mata, rantaian & laporan dikira untuk hari sebenar.', 'Up to 7 days back. Points, streaks & reports count for the real day.', 'Hingga 7 hari ke belakang.', 'حتى ٧ أيام للخلف.')}
            </div>
          </div>
          <button onClick={onClose} aria-label="close" className="w-8 h-8 rounded-full hover:bg-gray-100 flex items-center justify-center flex-shrink-0"><X className="w-4 h-4" /></button>
        </div>

        {(days || []).length > 1 && (
          <div className="px-3 py-2 flex gap-1.5 overflow-x-auto no-scrollbar" data-testid="catchup-days">
            {days.map(d => (
              <button key={d.dateStr} onClick={() => setDate(d.dateStr)} data-testid={`catchup-day-${d.dateStr}`}
                className={`flex-shrink-0 rounded-xl px-2.5 py-1.5 text-[11px] font-black border-2 ${d.dateStr === date ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-transparent bg-gray-50 text-eq-ink/60'}`}>
                {dayLabel(d, lang)}
                <span className={`ml-1 ${d.missed ? 'text-amber-600' : 'text-emerald-600'}`}>{d.missed ? `· ${d.missed}` : '✓'}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5">
          {days && days.length === 0 && (
            <div className="text-center py-10 text-[13px] text-eq-ink/50" data-testid="catchup-empty">
              {mode === 'kid' ? L(lang, 'Tiada apa untuk dikemas kini sekarang 🌟', 'Nothing to update right now 🌟', 'Tidak ada yang perlu diperbarui 🌟', 'لا شيء للتحديث 🌟') : L(lang, 'Tiada habit hari sebelum.', 'No habits on earlier days.', 'Tidak ada kebiasaan.', 'لا عادات.')}
            </div>
          )}
          {cur && (
            <div className="text-[11px] font-bold text-eq-ink/60 px-1">
              {dayLabel(cur, lang)} · {cur.done}/{cur.total} ✓{cur.pending ? ` · ${cur.pending} ⏳` : ''}
            </div>
          )}
          {rows === null && date && <div className="text-center py-8 text-eq-ink/40 text-sm">…</div>}
          {(rows || []).map(row => {
            const h = row.habit
            const icon = h.icon || HABIT_CATEGORIES[h.category]?.icon || '⭐'
            const sess = row.session ? SESSION_BY_ID[row.session] : null
            const done = row.status === 'verified'
            const waiting = row.status === 'claimed'
            return (
              <div key={row.key} data-testid={`catchup-row-${row.key}`}
                className={`flex items-center gap-2 rounded-2xl px-2.5 py-2 border ${done ? 'bg-emerald-50 border-emerald-100' : waiting ? 'bg-amber-50 border-amber-100' : 'bg-white border-gray-100'}`}>
                <span className="text-xl flex-shrink-0">{icon}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-bold text-eq-ink truncate">{getHabitTitle(h, lang)}</div>
                  <div className="text-[10px] text-eq-ink/50 truncate">
                    {sess && <>{sess.icon} {getSessionLabel(row.session, lang)} · </>}+{h.points || 0}
                    {done && <> · ✅ {row.rubric === 'ihsan' ? 'Ihsan' : L(lang, 'Sah', 'Done', 'Sah', 'تم')}</>}
                    {waiting && <> · ⏳ {L(lang, 'Menunggu Ibu/Ayah', 'Waiting for parent', 'Menunggu orang tua', 'بانتظار الوالدين')}</>}
                  </div>
                </div>
                {mode === 'kid' ? (
                  done ? <Check className="w-5 h-5 text-emerald-600" /> : waiting ? (
                    <button onClick={() => act(row, 'undo')} disabled={!!busy} data-testid={`catchup-undo-${row.key}`}
                      className="w-9 h-9 rounded-full bg-white border border-amber-200 flex items-center justify-center active:scale-90"><RotateCcw className="w-4 h-4 text-amber-700" /></button>
                  ) : (
                    <button onClick={() => act(row, 'claim')} disabled={!!busy} data-testid={`catchup-claim-${row.key}`}
                      className="rounded-full bg-emerald-500 text-white text-[12px] font-black px-3 py-2 active:scale-95 disabled:opacity-50">
                      {busy === row.key + 'claim' ? '…' : L(lang, 'Dah buat ✓', 'I did it ✓', 'Sudah ✓', 'فعلتها ✓')}
                    </button>
                  )
                ) : (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {(done || waiting) && (
                      <button onClick={() => act(row, 'belum')} disabled={!!busy} aria-label="not yet" data-testid={`catchup-belum-${row.key}`}
                        className="w-8 h-8 rounded-full bg-white border border-gray-200 flex items-center justify-center active:scale-90"><RotateCcw className="w-3.5 h-3.5 text-gray-500" /></button>
                    )}
                    <button onClick={() => act(row, 'ihsan')} disabled={!!busy} aria-label="ihsan" data-testid={`catchup-ihsan-${row.key}`}
                      className={`w-8 h-8 rounded-full flex items-center justify-center active:scale-90 ${row.rubric === 'ihsan' ? 'bg-amber-400 text-white' : 'bg-amber-50 text-amber-600 border border-amber-200'}`}><Sparkles className="w-3.5 h-3.5" /></button>
                    <button onClick={() => act(row, 'sah')} disabled={!!busy} aria-label="sah" data-testid={`catchup-sah-${row.key}`}
                      className={`w-8 h-8 rounded-full flex items-center justify-center active:scale-90 ${done && row.rubric !== 'ihsan' ? 'bg-emerald-500 text-white' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'}`}><Check className="w-4 h-4" strokeWidth={3} /></button>
                  </div>
                )}
              </div>
            )
          })}
          {msg && <div className="text-[11px] text-red-500 font-bold px-1" data-testid="catchup-error">{msg}</div>}
        </div>
      </div>
    </div>,
    document.body
  )
}

/** Entry button: shows only when an earlier day still has unticked habits. */
export function CatchUpButton({ days: allDays = [], lang = 'en', mode = 'parent', onClick, compact = false }) {
  const days = mode === 'kid' ? allDays.filter(d => d.daysAgo === 1) : allDays
  days.kidUntil = allDays.kidUntil
  const missed = days.reduce((n, d) => n + (d.missed || 0), 0)
  if (mode === 'kid' && missed === 0) return null
  if (mode !== 'kid' && days.length === 0) return null
  if (compact) {
    return (
      <button onClick={onClick} data-testid="catchup-open"
        className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-black px-2.5 py-1 active:scale-95">
        <Clock className="w-3 h-3" /> {L(lang, 'Hari sebelum', 'Earlier days', 'Hari sebelumnya', 'أيام سابقة')}{missed ? ` · ${missed}` : ''}
      </button>
    )
  }
  const icons = days.flatMap(d => d.missedIcons || []).slice(0, 5)
  return (
    <motion.button onClick={onClick} data-testid="catchup-open" whileTap={{ scale: 0.97 }}
      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
      className="relative mt-4 w-full overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-500 text-white px-4 py-4 shadow-lg text-left">
      <span className="absolute top-2 right-24 text-[9px] opacity-70">✦</span>
      <span className="absolute bottom-3 right-36 text-[7px] opacity-60">✦</span>
      <div className="flex items-center gap-3">
        <motion.span animate={{ rotate: [-8, 8, -8] }} transition={{ repeat: Infinity, duration: 3 }} className="text-4xl drop-shadow">🌙</motion.span>
        <div className="flex-1 min-w-0">
          <div className="text-[16px] font-black leading-tight">{L(lang, 'Semalam kamu dah buat?', 'Did you do these yesterday?', 'Kemarin sudah dilakukan?', 'هل فعلتها أمس؟')}</div>
          <div className="text-[11px] opacity-90 font-bold">{L(lang, `Jom tanda sekarang · sebelum Maghrib${days.kidUntil ? ` (${days.kidUntil})` : ''}`, `Tick them now · before Maghrib${days.kidUntil ? ` (${days.kidUntil})` : ''}`, `Ayo centang · sebelum Maghrib`, `حدّدها الآن · قبل المغرب`)}</div>
        </div>
        <span className="flex-shrink-0 rounded-2xl bg-amber-300 text-indigo-950 px-3 py-2 text-[13px] font-black shadow">{L(lang, 'Tanda ✓', 'Tick ✓', 'Centang ✓', 'حدّد ✓')}</span>
      </div>
      {icons.length > 0 && (
        <div className="mt-2.5 flex items-center gap-1.5">
          {icons.map((m, i) => (
            <span key={m.habitId || i} className="w-9 h-9 rounded-2xl bg-white/20 flex items-center justify-center text-xl">{m.icon || HABIT_CATEGORIES[m.category]?.icon || '⭐'}</span>
          ))}
          {missed > icons.length && <span className="text-[12px] font-black opacity-90">+{missed - icons.length}</span>}
        </div>
      )}
    </motion.button>
  )
}
/** Self-loading compact chip for a child card (parent side). */
export function CatchUpChip({ childId, lang = 'en', onOpen, refreshKey = 0 }) {
  const days = useCatchUp(childId, refreshKey)
  return <CatchUpButton days={days} lang={lang} mode="parent" compact onClick={onOpen} />
}

// ─────────────────────────────────────────────────────────────────
// Kid version — big picture cards, one tap = "I did it", cheerful feedback
const WEEKDAY = {
  ms: ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  id: ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'],
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
}
function KidCatchUpView({ lang, child, day, days, rows, until, busy, msg, onAct, onClose }) {
  const wd = day ? new Date(`${day.dateStr}T12:00:00Z`).getUTCDay() : null
  const dayName = wd != null ? (WEEKDAY[lang] || WEEKDAY.en)[wd] : ''
  const list = rows || []
  const ticked = list.filter(r => r.status === 'claimed' || r.status === 'verified').length
  const allTicked = list.length > 0 && ticked === list.length
  const pct = list.length ? Math.round((ticked / list.length) * 100) : 0
  return (
    <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center" data-testid="catchup-sheet">
      <div className="absolute inset-0 bg-indigo-950/60" onClick={onClose} />
      <motion.div initial={{ y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
        className="relative w-full max-w-md rounded-t-[32px] sm:rounded-[32px] flex flex-col max-h-[92dvh] overflow-hidden bg-gradient-to-b from-indigo-600 via-violet-600 to-violet-500"
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}>
        {/* Night sky header */}
        <div className="relative px-5 pt-5 pb-4 text-white">
          <span className="absolute top-3 left-8 text-[10px] opacity-70">✦</span>
          <span className="absolute top-8 left-24 text-[8px] opacity-60">✦</span>
          <span className="absolute top-4 right-20 text-[12px] opacity-80">✦</span>
          <button onClick={onClose} aria-label="close" data-testid="catchup-close"
            className="absolute top-3 right-3 w-10 h-10 rounded-full bg-white/15 flex items-center justify-center active:scale-90"><X className="w-5 h-5" /></button>
          <div className="flex items-center gap-3">
            <motion.div animate={{ rotate: [-6, 6, -6] }} transition={{ repeat: Infinity, duration: 3 }} className="text-5xl drop-shadow">🌙</motion.div>
            <div className="min-w-0">
              <div className="text-[12px] font-bold opacity-85">{L(lang, `Semalam · ${dayName}`, `Yesterday · ${dayName}`, `Kemarin · ${dayName}`, `أمس · ${dayName}`)}</div>
              <div className="text-xl font-black leading-tight">{L(lang, `${child?.nickname || ''}, apa kamu buat semalam?`, `${child?.nickname || ''}, what did you do yesterday?`, `${child?.nickname || ''}, apa yang kamu lakukan kemarin?`, `ماذا فعلت أمس؟`)}</div>
            </div>
          </div>
          <div className="mt-3 rounded-2xl bg-white/15 px-3 py-2">
            <div className="flex items-center justify-between text-[12px] font-black">
              <span>{L(lang, 'Tekan habit yang kamu dah buat 👇', 'Tap the habits you did 👇', 'Ketuk kebiasaan yang sudah kamu lakukan 👇', 'اضغط على ما فعلته 👇')}</span>
              <span data-testid="catchup-kid-progress">{ticked}/{list.length}</span>
            </div>
            <div className="mt-1.5 h-2.5 rounded-full bg-white/20 overflow-hidden">
              <motion.div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-yellow-200" animate={{ width: `${pct}%` }} />
            </div>
            <div className="mt-1 text-[10px] opacity-80">⏰ {L(lang, `Boleh tanda sehingga Maghrib${until ? ` (${until})` : ''} · Ibu/Ayah akan semak`, `You can tick until Maghrib${until ? ` (${until})` : ''} · a parent will check`, `Bisa sampai Maghrib${until ? ` (${until})` : ''} · orang tua akan memeriksa`, `حتى المغرب · سيتحقق والداك`)}</div>
          </div>
        </div>

        {/* Habit cards */}
        <div className="flex-1 overflow-y-auto bg-[#FFF8E7] rounded-t-[28px] px-3 pt-4 pb-3">
          {days && days.length === 0 && (
            <div className="text-center py-12" data-testid="catchup-empty">
              <div className="text-6xl">🌟</div>
              <div className="mt-2 font-black text-indigo-900">{L(lang, 'Semua sudah dikemas kini!', 'All up to date!', 'Semua sudah diperbarui!', 'كل شيء محدث!')}</div>
            </div>
          )}
          {rows === null && day && <div className="text-center py-10 text-3xl animate-pulse">🌙</div>}

          <AnimatePresence>
            {allTicked && (
              <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="mb-3 rounded-3xl bg-gradient-to-r from-amber-300 to-yellow-200 px-4 py-3 text-center shadow" data-testid="catchup-kid-alldone">
                <div className="text-3xl">🎉</div>
                <div className="font-black text-amber-950">{L(lang, 'Hebat! Semua dah ditanda', 'Awesome! All ticked', 'Hebat! Semua sudah dicentang', 'رائع! تم كل شيء')}</div>
                <div className="text-[11px] text-amber-900/80 font-bold">{L(lang, 'Mata masuk bila Ibu/Ayah sahkan 🎁', 'Points arrive when a parent checks 🎁', 'Poin masuk setelah orang tua memeriksa 🎁', 'تصل النقاط بعد التحقق 🎁')}</div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="grid grid-cols-2 gap-2.5">
            {list.map(row => {
              const h = row.habit
              const icon = h.icon || HABIT_CATEGORIES[h.category]?.icon || '⭐'
              const sess = row.session ? SESSION_BY_ID[row.session] : null
              const done = row.status === 'verified'
              const waiting = row.status === 'claimed'
              const isBusy = busy === row.key + 'claim' || busy === row.key + 'undo'
              const tap = () => { if (busy || done) return; onAct(row, waiting ? 'undo' : 'claim') }
              return (
                <motion.button key={row.key} onClick={tap} whileTap={{ scale: 0.93 }} layout data-testid={`catchup-kid-card-${row.key}`}
                  className={`relative rounded-3xl p-3 text-center border-[3px] transition-colors min-h-[140px] flex flex-col items-center justify-center ${
                    done ? 'bg-emerald-100 border-emerald-400' : waiting ? 'bg-amber-100 border-amber-400' : 'bg-white border-indigo-100 shadow-sm'}`}>
                  {(done || waiting) && (
                    <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className={`absolute -top-2 -right-2 w-8 h-8 rounded-full flex items-center justify-center text-white font-black shadow ${done ? 'bg-emerald-500' : 'bg-amber-500'}`}>
                      {done ? '✓' : '⏳'}
                    </motion.span>
                  )}
                  <motion.div key={row.status} initial={{ scale: 0.7 }} animate={{ scale: 1 }} className="text-5xl leading-none">{isBusy ? '⏳' : icon}</motion.div>
                  <div className="mt-2 text-[13px] font-black text-indigo-950 leading-tight line-clamp-2">{getHabitTitle(h, lang)}</div>
                  {sess && <div className="mt-1 text-[10px] font-bold text-indigo-700/70">{sess.icon} {getSessionLabel(row.session, lang)}</div>}
                  <div className={`mt-1.5 text-[10px] font-black rounded-full px-2 py-0.5 ${done ? 'bg-emerald-500 text-white' : waiting ? 'bg-amber-500 text-white' : 'bg-indigo-50 text-indigo-700'}`}>
                    {done ? L(lang, 'Disahkan!', 'Approved!', 'Disahkan!', 'تم!')
                      : waiting ? L(lang, 'Tunggu Ibu/Ayah · tekan untuk batal', 'Waiting · tap to undo', 'Menunggu · ketuk untuk batal', 'بالانتظار')
                      : L(lang, `Saya dah buat! +${h.points || 0}`, `I did it! +${h.points || 0}`, `Sudah! +${h.points || 0}`, `فعلتها! +${h.points || 0}`)}
                  </div>
                </motion.button>
              )
            })}
          </div>
          {msg && <div className="mt-3 text-center text-[12px] text-red-500 font-bold" data-testid="catchup-error">{msg}</div>}
          {list.length > 0 && (
            <button onClick={onClose} data-testid="catchup-kid-done"
              className="mt-4 w-full rounded-2xl bg-indigo-600 text-white font-black py-3.5 text-[15px] active:scale-[0.98] shadow">
              {allTicked ? L(lang, 'Siap! 🌟', 'Done! 🌟', 'Selesai! 🌟', 'تم! 🌟') : L(lang, 'Siap untuk semalam', "I'm done for yesterday", 'Selesai untuk kemarin', 'انتهيت')}
            </button>
          )}
        </div>
      </motion.div>
    </div>
  )
}
