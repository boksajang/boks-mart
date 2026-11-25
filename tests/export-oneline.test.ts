// 택배 엑셀 셀 한 줄 처리 — 줄바꿈(Enter)을 받지 못하는 택배사 프로그램 대비
import { describe, expect, it } from 'vitest'
import { buildExportTable, oneLine, writeExportBuffer } from '../src/main/invoice/exportExcel'
import { parseResultBuffer } from '../src/main/invoice/resultFile'
import { DEFAULT_SETTINGS } from '../src/shared/settings'
import type { ExportTemplate, PackageRow } from '../src/shared/ipc/invoice'

describe('택배 엑셀 셀 한 줄로', () => {
  it('줄바꿈·탭은 공백 하나, 제어 문자는 삭제, 숫자는 그대로', () => {
    expect(oneLine('문 앞에\r\n놓아주세요\n\n감사합니다')).toBe('문 앞에 놓아주세요 감사합니다')
    expect(oneLine('경비실\t맡김  부탁')).toBe('경비실 맡김 부탁')
    expect(oneLine('A B\u0007C')).toBe('A BC')
    expect(oneLine('  앞뒤 공백  ')).toBe('앞뒤 공백')
    expect(oneLine(3500)).toBe(3500)
  })

  it('양식 표의 모든 글자 셀이 한 줄이고 xlsx·csv에도 줄바꿈이 남지 않는다', async () => {
    const t: ExportTemplate = {
      id: 1,
      name: '테스트',
      carrier: 'LOGEN',
      isPreset: false,
      needsSampleCheck: false,
      fileType: 'xlsx',
      headerRow: true,
      keyMode: 'package',
      keySeparator: ',',
      columns: [
        { title: '주문번호', field: 'key' },
        { title: '수하인\n이름', field: 'receiverName' },
        { title: '상세주소', field: 'addr2' },
        { title: '물품명', field: 'labelName' },
        { title: '배송메시지', field: 'deliveryMemo' },
        { title: '택배운임', field: 'fare' }
      ],
      fareTypeMap: { 신용: '신용', 선불: '선불', 착불: '착불' },
      sortOrder: 0
    }
    const row = {
      packageNo: '261125-001',
      productOrderIds: ['1'],
      receiverName: '홍길동',
      addr2: '101동\r\n202호',
      labelName: '수건 외 1건',
      deliveryMemo: '부재 시\n경비실에 맡겨 주세요\t감사합니다',
      fare: 3500
    } as unknown as PackageRow
    const table = buildExportTable(t, [row], DEFAULT_SETTINGS)
    expect(table.header).toEqual(['주문번호', '수하인 이름', '상세주소', '물품명', '배송메시지', '택배운임'])
    expect(table.rows[0]).toEqual(['261125-001', '홍길동', '101동 202호', '수건 외 1건', '부재 시 경비실에 맡겨 주세요 감사합니다', 3500])

    for (const fileType of ['xlsx', 'csv'] as const) {
      const grid = parseResultBuffer(await writeExportBuffer(table, fileType), fileType)
      for (const cell of grid.rows.flat()) expect(cell).not.toMatch(/[\r\n\t]/)
    }

    // '줄바꿈' 방식: 물품명 칸만 셀 안 줄바꿈을 살리고 나머지는 계속 한 줄
    const nl = { ...DEFAULT_SETTINGS, print: { ...DEFAULT_SETTINGS.print, labelMulti: 'newline' as const } }
    const multi = { ...row, labelName: '수건\r\n\n 텀블러\t파랑 \n칫솔' } as unknown as PackageRow
    const t2 = buildExportTable(t, [multi], nl)
    expect(t2.rows[0][3]).toBe('수건\n텀블러 파랑\n칫솔')
    expect(t2.rows[0][2]).toBe('101동 202호')
    expect(t2.rows[0][4]).toBe('부재 시 경비실에 맡겨 주세요 감사합니다')
    const xgrid = parseResultBuffer(await writeExportBuffer(t2, 'xlsx'), 'xlsx')
    expect(xgrid.rows.flat()).toContain('수건\n텀블러 파랑\n칫솔')
    // 다른 방식에서는 물품명에 줄바꿈이 들어와도 한 줄
    expect(buildExportTable(t, [multi], DEFAULT_SETTINGS).rows[0][3]).toBe('수건 텀블러 파랑 칫솔')
  })
})
