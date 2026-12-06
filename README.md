<p align="center">
  <img src="resources/icon.png" width="96" alt="boks-mart 아이콘" />
</p>

<h1 align="center">boks-mart</h1>

<p align="center">네이버 스마트스토어 주문 처리를 PC 한 곳에서 끝내는 포터블 데스크톱 앱</p>

---

## 주요 기능

- **주문 가져오기**: 네이버 커머스API로 신규·배송준비·취소요청 주문을 자동으로 모으고, 새 주문이 오면 알림을 띄웁니다.
- **발주확인·발송처리**: 여러 건을 한 번에 처리하고 발송지연·취소 승인도 할 수 있습니다.
- **송장 만들기**: 합포장을 묶고, 택배사 프로그램에 넣을 엑셀을 만듭니다. 양식은 택배사 샘플 엑셀로 등록합니다.
- **송장정보 등록**: 택배사 결과 파일을 올리면 송장번호를 맞춰 네이버로 한 번에 발송처리합니다.
- **출력**: 피킹 리스트와 주문 내역서(고객마다 1장)를 출력하거나 PDF로 저장합니다.
- **현황·통계**: 대시보드, 일별·월별 매출, 상품별 집계, 처리 내역을 봅니다.
- **데이터 보호**: 자동·수동 백업과 복원, 개인정보 보관 기간 정리, 테스트 모드(네이버 반영 잠금)를 지원합니다.

## 설치

설치 과정이 없는 **포터블 앱**입니다.

1. [Releases](https://github.com/boksajang/boks-mart/releases/latest)에서 `boks-mart-<버전>-win-x64.zip`을 내려받습니다.
2. 쓰기 가능한 폴더(예: `D:\boks-mart`)에 압축을 풉니다.
3. `boks-mart.exe`를 실행하고, 처음 화면에서 커머스API 애플리케이션 ID와 시크릿을 입력합니다.

프로그램과 데이터(`data/`, `output/`)는 모두 압축을 푼 폴더 안에만 저장됩니다. 다른 PC로 옮길 때는 폴더를 통째로 복사하면 됩니다. 자세한 내용은 [배포 안내](docs/배포안내.md)를 참고하세요.

### 필요한 것

- Windows 10/11 (x64). macOS는 소스에서 직접 빌드해야 합니다.
- 네이버 커머스API센터에서 발급한 애플리케이션 (API 그룹: 주문 판매자)
- 앱을 실행하는 PC의 공인 IP를 커머스API센터에 등록

## 개발

```bash
npm install
npm run dev          # 개발 실행
npm run typecheck    # 타입 검사
npm test             # 단위 테스트 (vitest)
npm run mock:naver   # 모의 네이버 API 서버 (실제 키 없이 시험)
```

- 구성: Electron · electron-vite · React · TypeScript · better-sqlite3
- 구조와 개발 규약은 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)에 있습니다.

## 라이선스

[MIT](LICENSE) © 2026 복사장
