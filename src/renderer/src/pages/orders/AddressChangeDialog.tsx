// 배송지 변경 대화상자 (4-1장) — 주문 담당 모듈이 구현. 송장 만들기 우클릭에서도 사용
// 계약: 같은 배송지를 공유하는 상품주문번호 목록(보통 주문번호 1개 또는 포장 1개 단위)을 받는다. 발송 전 주문만 가능
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, MapPin, X } from 'lucide-react'
import { Modal } from '@/components/Modal'
import { Checkbox } from '@/components/Inputs'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { SELLER_CENTER_URLS } from '@shared/constants'
import type { AddressFields, AddressInfoRes, ChangeAddressRes } from '@shared/ipc/orders'
import { AddressConflictPanel } from './AddressConflictPanel'
import { baseAddressOf, loadPostcode } from './postcode'
import { errorMessage } from './common'
import './orders.css'

export interface AddressChangeDialogProps {
  open: boolean
  productOrderIds: string[]
  onClose: (changed: boolean) => void
}

const FIELDS: { key: keyof AddressFields; label: string; placeholder?: string; required?: boolean }[] = [
  { key: 'receiverName', label: '수취인', required: true },
  { key: 'tel1', label: '연락처1', placeholder: '010-0000-0000', required: true },
  { key: 'tel2', label: '연락처2', placeholder: '없으면 비워 두세요' },
  { key: 'zip', label: '우편번호', placeholder: '5자리', required: true },
  { key: 'addr1', label: '기본주소', required: true },
  { key: 'addr2', label: '상세주소', placeholder: '동·호수 등' },
  { key: 'deliveryMemo', label: '배송메시지' }
]

const digits = (s: string) => s.replace(/[^0-9]/g, '')

function validate(a: AddressFields): Partial<Record<keyof AddressFields, string>> {
  const e: Partial<Record<keyof AddressFields, string>> = {}
  if (!a.receiverName.trim()) e.receiverName = '수취인을 입력해 주세요.'
  const t1 = digits(a.tel1)
  if (t1.length < 8 || t1.length > 12) e.tel1 = '연락처를 정확히 입력해 주세요.'
  if (a.tel2.trim() && (digits(a.tel2).length < 8 || digits(a.tel2).length > 12)) e.tel2 = '정확히 입력하거나 비워 주세요.'
  if (!/^\d{5}$/.test(a.zip.trim())) e.zip = '숫자 5자리로 입력해 주세요.'
  if (!a.addr1.trim()) e.addr1 = '기본주소를 입력해 주세요.'
  return e
}

const same = (a: AddressFields, b: AddressFields) => (Object.keys(a) as (keyof AddressFields)[]).every((k) => a[k].trim() === b[k].trim())

export default function AddressChangeDialog({ open, productOrderIds, onClose }: AddressChangeDialogProps) {
  const toast = useToast()
  const { navigate } = useApp()
  const [info, setInfo] = useState<AddressInfoRes | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState<AddressFields | null>(null)
  const [reason, setReason] = useState('')
  const [withSiblings, setWithSiblings] = useState(true)
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<ChangeAddressRes | null>(null)
  const [savedIds, setSavedIds] = useState<string[]>([])
  const [synced, setSynced] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const embedRef = useRef<HTMLDivElement>(null)
  const addr2Ref = useRef<HTMLInputElement>(null)
  const idsKey = productOrderIds.join(',')

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const r = await api('orders:addressInfo', { productOrderIds })
      setInfo(r)
      setForm({ ...r.address.current })
    } catch (e) {
      setLoadError(errorMessage(e))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey])

  useEffect(() => {
    if (!open) return
    setInfo(null)
    setForm(null)
    setReason('')
    setWithSiblings(true)
    setTouched(false)
    setResult(null)
    setSynced(false)
    setSearchOpen(false)
    setSearchError(null)
    void load()
  }, [open, load])

  // 우편번호 검색 — 대화상자 안에 끼워 넣기
  useEffect(() => {
    if (!searchOpen) return
    let alive = true
    setSearchError(null)
    loadPostcode()
      .then((Postcode) => {
        if (!alive || !embedRef.current) return
        embedRef.current.innerHTML = ''
        new Postcode({
          width: '100%',
          height: '100%',
          oncomplete: (d) => {
            setForm((f) => (f ? { ...f, zip: d.zonecode, addr1: baseAddressOf(d), addr2: '' } : f))
            setSearchOpen(false)
            setTimeout(() => addr2Ref.current?.focus(), 50)
          }
        }).embed(embedRef.current, { autoClose: false })
      })
      .catch((e) => {
        if (alive) setSearchError(`${errorMessage(e)} 우편번호와 주소를 직접 입력해 주세요.`)
      })
    return () => {
      alive = false
    }
  }, [searchOpen])

  const errors = useMemo(() => (form ? validate(form) : {}), [form])
  const hasErrors = Object.keys(errors).length > 0
  const unchanged = !!(form && info && same(form, info.address.current))
  const targetIds = useMemo(() => {
    if (!info) return []
    const base = info.targets.map((t) => t.productOrderId)
    return withSiblings ? [...base, ...info.siblings.map((s) => s.productOrderId)] : base
  }, [info, withSiblings])

  const exportedPkgs = info?.packages.filter((p) => p.exported) ?? []
  const partialPkgs = info?.packages.filter((p) => p.bundled && p.affectedCount < p.memberCount) ?? []

  const save = async () => {
    setTouched(true)
    if (!form || hasErrors || !info) return
    setSaving(true)
    try {
      const r = await api('orders:changeAddress', { productOrderIds: targetIds, address: form, reason })
      setResult(r)
      setSavedIds(targetIds)
      toast({ level: 'success', message: `배송지를 변경했습니다. (${r.changed}건)` })
    } catch (e) {
      toast({ level: 'error', message: errorMessage(e) })
    } finally {
      setSaving(false)
    }
  }

  const toggleSynced = async (v: boolean) => {
    setSynced(v)
    try {
      await api('orders:markAddressSynced', { productOrderIds: savedIds, synced: v })
    } catch (e) {
      setSynced(!v)
      toast({ level: 'error', message: errorMessage(e) })
    }
  }

  const close = () => onClose(!!result)
  const set = (k: keyof AddressFields, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f))

  const orderNos = info ? [...new Set(info.targets.map((t) => t.orderId))] : []

  // ── 저장 후 안내 ──
  if (result) {
    return (
      <Modal
        open={open}
        title="배송지 변경 완료"
        onClose={close}
        width="md"
        footer={
          <button className="btn primary" onClick={close}>
            닫기
          </button>
        }
      >
        <div className="ord-done">
          <div className="ord-done-head">
            <CheckCircle2 size={18} className="text-accent" />
            <span>앱 안의 배송지를 바꿨습니다. 택배 엑셀·포장 확인표에 새 주소가 들어갑니다.</span>
          </div>
          <div className="ord-notice">
            <div className="ord-notice-title">스마트스토어센터에도 수정하세요</div>
            <p className="muted">
              네이버에는 자동으로 반영되지 않습니다. 판매관리 &gt; 발주(주문)확인/발송관리 &gt; 고객 배송지 정보수정에서 같은 주소로 바꿔 주세요.
            </p>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => void api('app:openExternal', SELLER_CENTER_URLS.delivery)}>
                <ExternalLink size={14} /> 스마트스토어센터 열기
              </button>
              <Checkbox checked={synced} onChange={(v) => void toggleSynced(v)}>
                네이버에도 수정함
              </Checkbox>
            </div>
          </div>
          {result.reexportPackages.length > 0 && (
            <div className="ord-warn">
              <AlertTriangle size={16} />
              <div className="grow">
                <b>택배 엑셀을 다시 만들고 송장을 재출력해야 합니다.</b>
                <div className="muted">이미 엑셀을 만든 포장: {result.reexportPackages.join(', ')}</div>
                <button
                  className="btn sm"
                  style={{ marginTop: 6 }}
                  onClick={() => {
                    navigate({ page: 'invoiceCreate', params: { reexport: result.reexportPackages.join(',') } })
                    close()
                  }}
                >
                  송장 만들기에서 다시 저장하기
                </button>
              </div>
            </div>
          )}
          {result.partialBundlePackages.length > 0 && (
            <div className="ord-warn">
              <AlertTriangle size={16} />
              <div className="grow">
                합포장으로 묶인 포장({result.partialBundlePackages.join(', ')}) 중 일부 주문만 주소가 바뀌었습니다. 묶음은 자동으로 풀지 않으니 송장 만들기에서 확인해 주세요.
              </div>
            </div>
          )}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      open={open}
      title={
        <>
          <MapPin size={17} /> 배송지 변경
          {orderNos.length > 0 && <span className="faint ord-title-sub">주문 {orderNos.join(', ')}</span>}
        </>
      }
      onClose={close}
      width="lg"
      persistent={saving}
      footer={
        <>
          {info?.editable && <span className="faint ord-foot-note">대상 {targetIds.length}건</span>}
          <span className="spacer" />
          <button className="btn" onClick={close} disabled={saving}>
            취소
          </button>
          {info?.editable && (
            <button className="btn primary" onClick={() => void save()} disabled={saving || !form || unchanged || (touched && hasErrors)}>
              {saving ? '저장 중…' : '저장'}
            </button>
          )}
        </>
      }
    >
      {loadError && <div className="banner red">{loadError}</div>}
      {!info && !loadError && (
        <div className="empty">
          <div className="spinner" />
        </div>
      )}
      {info && !info.editable && (
        <div className="ord-warn">
          <AlertTriangle size={16} />
          <span>{info.blockedReason}</span>
        </div>
      )}
      {info && info.address.conflict && (
        <AddressConflictPanel
          productOrderIds={info.targets.map((t) => t.productOrderId)}
          state={info.address}
          onResolved={() => {
            void load()
          }}
        />
      )}
      {info && info.editable && form && (
        <div className="ord-addr-form">
          {info.siblings.length > 0 && (
            <Checkbox checked={withSiblings} onChange={setWithSiblings}>
              같은 주문의 다른 상품 {info.siblings.length}건도 함께 변경
            </Checkbox>
          )}
          {exportedPkgs.length > 0 && (
            <div className="ord-warn">
              <AlertTriangle size={16} />
              <span>
                이미 택배 엑셀을 만든 포장({exportedPkgs.map((p) => p.packageNo).join(', ')})이 있습니다. 저장하면 택배 엑셀을 다시 만들고 송장을 재출력해야 합니다.
              </span>
            </div>
          )}
          {partialPkgs.length > 0 && (
            <div className="ord-warn">
              <AlertTriangle size={16} />
              <span>합포장 포장({partialPkgs.map((p) => p.packageNo).join(', ')})의 다른 주문은 주소가 바뀌지 않습니다. 묶음은 자동으로 풀지 않습니다.</span>
            </div>
          )}
          <div className="ord-addr-grid">
            <div className="ord-addr-h" />
            <div className="ord-addr-h">기존 값</div>
            <div className="ord-addr-h">새 값</div>
            {FIELDS.map((f) => {
              const err = touched ? errors[f.key] : undefined
              const changed = form[f.key].trim() !== info.address.current[f.key].trim()
              return (
                <div key={f.key} className="ord-addr-row">
                  <label className="ord-addr-label" htmlFor={`addr-${f.key}`}>
                    {f.label}
                    {f.required && <span className="text-danger"> *</span>}
                  </label>
                  <input className="input" readOnly value={info.address.current[f.key]} tabIndex={-1} title={info.address.current[f.key]} />
                  <div className="ord-addr-input">
                    <div className="row">
                      <input
                        id={`addr-${f.key}`}
                        ref={f.key === 'addr2' ? addr2Ref : undefined}
                        className={`input grow ${changed ? 'ord-changed' : ''}`}
                        value={form[f.key]}
                        placeholder={f.placeholder}
                        maxLength={f.key === 'deliveryMemo' ? 300 : f.key === 'zip' ? 5 : 200}
                        inputMode={f.key === 'zip' || f.key.startsWith('tel') ? 'numeric' : undefined}
                        onChange={(e) => set(f.key, e.target.value)}
                        aria-invalid={!!err}
                      />
                      {f.key === 'zip' && (
                        <button className="btn" type="button" onClick={() => setSearchOpen((v) => !v)}>
                          {searchOpen ? <X size={14} /> : <MapPin size={14} />}
                          {searchOpen ? '검색 닫기' : '주소 검색'}
                        </button>
                      )}
                    </div>
                    {err && <div className="ord-err">{err}</div>}
                  </div>
                </div>
              )
            })}
          </div>
          {searchOpen && (
            <div className="ord-postcode">
              {searchError ? (
                <div className="ord-warn">
                  <AlertTriangle size={16} />
                  <span>{searchError}</span>
                </div>
              ) : (
                <div className="ord-postcode-wrap">
                  <div className="ord-postcode-loading">
                    <div className="spinner" />
                  </div>
                  {/* 외부 스크립트가 직접 채우는 영역 — React 자식 없음 */}
                  <div className="ord-postcode-embed" ref={embedRef} />
                </div>
              )}
            </div>
          )}
          <div className="field">
            <label htmlFor="addr-reason">변경 사유 메모</label>
            <input id="addr-reason" className="input" value={reason} maxLength={300} placeholder="예: 11/23 고객 전화" onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
      )}
    </Modal>
  )
}
