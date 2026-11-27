# JT Academy 소방설비전기기사 앱 아키텍처 및 데이터 가이드

이 문서는 앱의 데이터 흐름, 파일 구조, Firebase 연동의 실제 역할, 데이터 파이프라인 및 배포 구조를 나중에 쉽게 참조할 수 있도록 정리한 기술 가이드입니다.

---

## 목차
1. [기출문제 DB와 Firebase의 실제 역할](#1-기출문제-db와-firebase의-실제-역할)
2. [프로젝트 내 숨김 폴더(.) 및 정리 내역](#2-프로젝트-내-숨김-폴더-및-정리-내역)
3. [빌드(npm run build)와 최적화가 필요 없는 이유](#3-빌드npm-run-build와-최적화가-필요-없는-이유)
4. [data 폴더의 구성 및 역할](#4-data-폴더의-구성-및-역할)
5. [기출문제(fire_questions.json) 생성 파이프라인](#5-기출문제fire_questionsjson-생성-파이프라인)
6. [회로도/도식 이미지 저장 및 서빙 아키텍처](#6-회로도도식-이미지-저장-및-서빙-아키텍처)
7. [GitHub Pages 배포 및 장단점](#7-github-pages-배포-및-장단점)

---

## 1. 기출문제 DB와 Firebase의 실제 역할

* **기출문제의 실제 위치**: 
  - 기출문제는 Firebase DB에 있지 않으며, 로컬 정적 JSON 파일(`data/fire_questions.json`)에서 브라우저가 직접 `fetch`하여 읽어옵니다 (`src/dataLoader.js`).
* **Firebase의 실제 역할 (`src/cloudSync.js`, `src/firebaseClient.js`)**:
  - **Firebase Auth**: 사용자 계정 로그인 / 회원가입.
  - **Firestore (`users/{uid}/progress/app`)**: 사용자의 개인 학습 진도, 오답 노트, 북마크 데이터를 `localStorage`와 클라우드 간에 동기화(Cloud Sync)하는 용도입니다.
  - 기본적으로 비로그인 상태에서는 `localStorage`로만 동작하며, 로그인 시 클라우드 동기화가 활성화되는 하이브리드 구조입니다.

---

## 2. 프로젝트 내 숨김 폴더(.) 및 정리 내역

| 폴더 / 파일 | 정체 및 생성 원인 | 정리 상태 |
| :--- | :--- | :---: |
| `.agents` | AI 에이전트 시스템(Antigravity 등)의 커스텀 설정 루트 (빈 폴더) | 삭제 완료 |
| `.codex` | AI 코딩 보조 도구(Codex/Cursor 등) 세션/캐시 폴더 (빈 폴더) | 삭제 완료 |
| `.playwright-cli`<br>`.playwright-mcp` | E2E 브라우저 테스트 도구가 남긴 화면 스냅샷(`*.yml`), 콘솔 로그(`*.log`), 스크린샷(`*.png`) | 삭제 완료 |
| `firestore-debug.log` | 과거 Firebase 로컬 에뮬레이터 실행 시 남은 디버그 로그 파일 | 삭제 완료 |
| `tmp/`, `backups/` | 과거 일회성 스크립트, PDF 리포트, 날짜별 UI 백업본 | 삭제 완료 |
| `.vscode/` | 에디터 작업영역 설정 | 유지 |
| `.git/`, `.github/` | 형상 관리 및 GitHub Actions 워크플로 설정 | 유지 |

---

## 3. 빌드(npm run build)와 최적화가 필요 없는 이유

* **모던 프론트엔드에서의 일반적인 빌드**:
  - TypeScript/React 문법을 구형 브라우저가 아는 코드로 번역(트랜스파일링), 수백 개 파일을 하나로 합치기(번들링), 미사용 코드 제거(트리 쉐이킹), 공백/변수명 압축(Minification) 작업.
* **현재 앱에서 빌드가 필요 없는 이유**:
  - **순수 웹 표준(Vanilla JS / ES 모듈)**: React나 TypeScript 없이 브라우저가 100% 직접 해석할 수 있는 표준 자바스크립트로 작성되었습니다.
  - **초경량 구조**: 전체 JS 코드가 수백 KB 수준으로 가벼우며, HTTP/2 프로토콜을 통해 여러 파일이 지연 없이 즉시 병렬 로드됩니다.
  - **개발 효율성**: 빌드 대기 시간이 0초이며, 코드를 수정하고 브라우저 새로고침(F5)만 누르면 즉시 반영됩니다.
* **이 프로젝트에서 "빌드"가 쓰이는 유일한 경우**:
  - 프론트엔드 UI 빌드가 아니라, **새로운 기출문제를 가공하여 JSON으로 뽑아내는 데이터 파이프라인(`npm run data:build`, `npm run data:rebuild-app`)**을 의미합니다.

---

## 4. data 폴더의 구성 및 역할

### ① 핵심 실서비스 데이터 (앱이 직접 호출)
* **`fire_questions.json`** (~7.8MB): 2003~2022년 전회차 기출문제 데이터베이스. 질문, 4지선다 보기, 정답, 해설, 출제연도 정보 포함.
* **`fire_lessons.json`** (~560KB): 과목별 단원 및 개념 학습 요약, 빈칸 암기 카드 데이터.
* **`fire_subjects.json`** (~1KB): 4개 과목(소방원론, 소방전기회로, 소방관계법규, 소방전기시설의 구조 및 원리) 메타데이터.
* **`fire_mock-exam.json`** (~30KB): 실전 모의시험 세트 구성 데이터.
* **`02_learning_paths.json`** (~390KB): 단계별 추천 학습 로드맵.
* **`question_relations.json`** (~1.9MB): 문제 간 유사도 분석 및 연관 문제 추천망.

### ② 원본 및 중간 데이터
* **`data/raw/cbtbank/`**: 2003년 1회부터 2022년까지 총 59개 회차별 원본 JSON 파일 및 이미지 폴더 보관.
* **`questions.cbtbank.json` / `questions.merged.json`**: 파싱 및 병합 과정의 중간 가공 파일.
* **`data/learning/v2-compatible/`**: 모듈화된 v2 학습 패키지 규격.
* **`data/seed/`**: 외부 DB 구축 시 일괄 입력용 시드 데이터.

---

## 5. 기출문제(fire_questions.json) 생성 파이프라인

```mermaid
flowchart TD
    A["1단계: 회차별 원본 수집<br>(data/raw/cbtbank/*.json, 59개 회차)"] --> B["2단계: 표준화 스크립트 실행<br>(scripts/generate-fire-questions-from-raw.mjs)"]
    B -->|과목코드 매핑 / 정답률 기반 난이도 분류 / 4지선다 객체화 / 이미지 경로 정규화| C["3단계: 최종 앱용 단일 DB 빌드<br>(data/fire_questions.json, 7.8MB)"]
    C --> D["4단계: 후처리 분석<br>(scripts/detect-question-relations.mjs -> question_relations.json)"]
    C --> E["해설 띄어쓰기 정제<br>(scripts/normalize-explanation-spacing.mjs)"]
```

---

## 6. 회로도/도식 이미지 저장 및 서빙 아키텍처

### 저장 위치
* **로컬 폴더**: `data/raw/cbtbank/images/nc/`
  - 회차별 59개 폴더(`nc20030316` ~ `nc20220424`) 내에 도식/회로도 `.gif` 파일 저장.

### Firebase Storage를 적용한 이유
1. **Git 저장소 비대화 방지 (Git Bloat)**: 바이너리 이미지 수천 개가 Git 히스토리에 쌓이면 `git push`/`clone` 속도가 현저히 느려집니다.
2. **GitHub Pages 월간 대역폭(100GB) 절약**: 사용자가 문제를 풀 때마다 발생하는 이미지 트래픽을 구글 클라우드로 분산합니다.
3. **배포 없는 유연한 이미지 교체**: 오탈자나 화질 개선 시 코드 재배포 없이 클라우드 이미지만 즉시 덮어쓸 수 있습니다.

### 자동 대체(Fallback) 구조 (`src/ui.js`)
* **1순위**: Firebase Storage 설정 시 클라우드 버킷(`fire/raw/images/...`)에서 로드.
* **2순위**: 클라우드 미설정 또는 로컬 실행 시 로컬 경로(`data/raw/cbtbank/images/...`)에서 직접 로드.

---

## 7. GitHub Pages 배포 및 장단점

* **설정 파일**: [`.github/workflows/pages.yml`](../.github/workflows/pages.yml)
* **배포 트리거**: `main` 브랜치에 `push` 시 GitHub Actions를 통해 자동 배포.
* **배포 주소**: `https://choijongtack.github.io/Engineer_Electricity/`

### 장점
* **호스팅 비용 0원 & HTTPS(SSL) 자동 지원**.
* **GitHub Actions 자동화**: 코드 수정 후 푸시만 하면 즉시 반영.
* **서버 다운 없는 안정성**: 마이크로소프트 글로벌 인프라 기반.

### 고려사항
* 동적 백엔드 프로그램(Node.js 서버 등)을 직접 돌릴 수 없으므로, 사용자 계정/진도 동기화는 현재처럼 외부 BaaS(Firebase)를 활용해야 합니다.
