# 포스핀 Phosphene: Mac용 무료 로컬 오프라인 AI 영상·이미지·음악 제작 스튜디오

**포스핀(Phosphene)은 클라우드, API 키, 회원가입, NVIDIA 그래픽카드 없이 내 Apple Silicon Mac에서 오디오가 동기화된 AI 영상, 고해상도 이미지, 보컬 노래, 한국어 음성 더빙을 오프라인으로 생성하는 무료 MIT 오픈소스 macOS 네이티브 AI 제작 스튜디오입니다.** Apple MLX 위에서 LTX-2.5, Ideogram 4.6 Dev, Ming-Image 0.2 Design, [ACE Music](https://acemusic.ai) V1 Flash, YuE2, FLUX 3 Klein, Qwen3-TTS 등을 네이티브로 구동합니다.

**현재 버전: v5.2.11.** 네이티브 Mac 앱(`.dmg`) 또는 Pinokio 원클릭 설치 · M1~M6 지원 · 16 GB 통합 메모리부터 · MIT 오픈소스 라이선스 · 제작자 Mr Bizarro

<p align="center">
  <a href="https://phosphene.video/ko/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=home&amp;utm_content=hero"><img src="assets/readme/app_video.webp" alt="포스핀 Phosphene Mac 앱 화면: Video 탭에서 LTX-2.5를 선택하고 프롬프트 입력창, 플레이어, Mac 로컬에서 생성된 사운드 포함 AI 영상 갤러리가 표시된 모습" width="100%"></a>
</p>

<p align="center">
  <a href="https://phosphene.video/ko/download/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=download&amp;utm_content=hero"><b>Mac용 무료 다운로드</b></a> ·
  <a href="https://phosphene.video/ko/features/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=website&amp;utm_content=hero-features">전체 기능 보기</a> ·
  <a href="https://phosphene.video/ko/mac-requirements/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=website&amp;utm_content=hero-requirements">내 Mac에서 돌아갈까?</a> ·
  <a href="https://phosphene.video/ko/benchmarks/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=benchmarks&amp;utm_content=hero-benchmarks">4,708대 Mac 실측 벤치마크</a> ·
  <a href="https://phosphene.video/ko/docs/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=docs&amp;utm_content=hero">한국어 문서</a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文（光幻 Phosphene）</a> ·
  <a href="https://phosphene.video/zh-hant/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=i18n&amp;utm_content=lang-bar">繁體中文</a> ·
  <a href="https://phosphene.video/ja/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=i18n&amp;utm_content=lang-bar">日本語（フォスフェン）</a> ·
  <b>한국어（포스핀 Phosphene）</b>
</p>

## 핵심 요약

- **올인원 오프라인 크리에이티브 스튜디오:** 사운드가 동시에 생성되는 텍스트 투 비디오(Text-to-Video) 및 이미지 투 비디오(Image-to-Video), 기존 움직임·오디오를 유지한 채 피사체를 바꾸는 비디오 리메이크(Remake), 립싱크(Lip-sync), 원테이크 롱샷(One Shot), 멀티샷 스토리보드, 로컬 자동 자막을 지원하는 멀티트랙 타임라인 편집기, 정확한 텍스트 타이포그래피 및 네이티브 투명 배경(RGBA PNG) 이미지 생성·편집, 보컬 포함 완곡 AI 작곡, 한국어 포함 다국어 음성 합성(TTS), 로컬 캐릭터 LoRA 학습까지 하나의 앱에 담았습니다.
- **내장 오픈 웨이트 및 로컬 MLX 모델:** LTX-2.5(Lightricks), Ideogram 4.6 Dev, Ming-Image 0.2 Design(MIT 라이선스, 네이티브 투명 RGBA PNG), [ACE Music](https://acemusic.ai) V1 Flash, YuE2, Qwen3-TTS(한국어 지원), Qwen-Image-Edit, FLUX.2 [klein], FLUX 3 Klein, Gemma, MiniMax H3 / Hailuo H3 및 MiniMax-H3-Image *(참고: MiniMax H3 계열 업스트림 모델 라이선스는 한국·미국·EU·영국을 제외하며, 한국에서는 LTX-2.5, Ideogram 4.6 Dev, Ming-Image 0.2 Design, ACE Music, YuE2, Qwen3-TTS, FLUX 3 Klein 등 핵심 MLX 엔진을 지역 제한 없이 사용할 수 있습니다)*.
- **지원 환경:** Apple Silicon Mac (M1~M6 시리즈 칩, 16 GB 통합 메모리 이상). Intel Mac 및 Windows는 지원하지 않습니다.
- **설치 방식:** Apple 공증(Notarized) 네이티브 macOS `.dmg` 앱 또는 Pinokio 원클릭 설치(외장 Thunderbolt/USB-C SSD에 모델 폴더 저장 완벽 지원).
- **비용:** 무료 MIT 오픈소스. 크레딧 차감, 워터마크, 건당 과금이 없습니다. 선택형 Pro 구독은 프로젝트 개발과 신규 모델 포팅을 후원합니다.
- **완벽한 프라이버시:** 모든 렌더링이 사용자 Mac 로컬에서만 실행됩니다. 프롬프트, 사진, 오디오, 영상 파일이 외부 서버로 업로드되지 않습니다.

## 포스핀(Phosphene)으로 만들 수 있는 작업들

### 1. 사운드 동시 생성 시네마틱 AI 영상: Apple Silicon 최적화 LTX-2.5

Lightricks의 오픈 웨이트 모델 LTX-2.5를 Apple MLX로 구동해 **화면, 대사/보이스, 환경음, 카메라 움직임을 한 번의 렌더링으로 동시에 생성**합니다. 한국을 포함한 전 세계 어디서나 지역 제약 없이 사용할 수 있는 주력 비디오 엔진입니다.

- **5.2.11 저용량 통합 메모리 대폭 확장:** **16 GB** MacBook Air나 Mac mini에서도 **`1024×576` Standard/Balanced 5초 사운드 포함 영상**(피크 메모리 약 **5.7 GB**; Pro 가속 시에도 `768×448`로 줄지 않고 `1024×576` 유지)을 바로 생성하며, **24 GB** Mac부터는 풀사이즈 **`1280×704` Standard 5초 영상**(기존 48 GB 필요)이 열립니다. `48 GB` 이상 Mac에서는 해상도 제한 해제 및 Pro 네이티브 **Full HD 1080p** 고속 렌더링을 지원합니다 *(5.2.11 저용량 메모리 구간은 해당 메모리 예산으로 제한한 M4 Max에서 실측 검증됨)*.
- **세밀한 연출 제어:** 텍스트 투 비디오, 이미지 투 비디오, 시작·끝 프레임 지정, 다중 키프레임(Multi-keyframe), 카메라 무빙 프리셋, 기존 영상 연장(Extend), 무음 영상에 효과음·배경음을 입히는 **Add sound**, 그리고 비디오 리메이크를 모두 지원합니다.

<p align="center">
  <img src="assets/readme/gold_tear.webp" alt="돌 조각상의 눈에서 녹아내린 황금 눈물이 흐르는 장면, Mac에서 포스핀 Phosphene의 LTX-2.5 이미지 투 비디오로 로컬 제작" width="49%">
  <img src="assets/readme/drowned_ballroom.webp" alt="잠수부가 랜턴을 들고 수중 연회장을 탐험하는 장면, Mac에서 포스핀 Phosphene의 LTX-2.5 텍스트 투 비디오로 로컬 제작" width="49%">
</p>
<p align="center"><sub>LTX-2.5로 단일 Mac에서 로컬 렌더링한 이미지 투 비디오 및 텍스트 투 비디오 샘플</sub></p>

### 2. 유튜브 썸네일·타이포그래피·투명 배경(누끼) 이미지: Ideogram 4.6 Dev, Ming-Image 0.2 Design, FLUX 3 Klein

**Images** 탭에서 자연어로 이미지를 생성·편집하고, 클릭 한 번으로 바로 비디오 탭으로 보내 움직이는 영상으로 전환할 수 있습니다.

- **Ideogram 4.6 Dev (5.2.11부터 `16 GB+` 지원):** 포스터·유튜브 썸네일급 정확한 영문/디자인 타이포그래피, 사실적인 인물·제품 사진, 그래픽 디자인에 특화된 4-bit Apple MLX 엔진입니다. **5.2.11부터 16 GB Mac에서도 최대 4장의 참조 사진과 로컬 Magic Prompt 편집이 가능**하며(Ultra 4K는 `24 GB+`), M4 Max(64 GB) 기준 표준 생성 약 **1분 20초**가 소요되고 **Face Lock(캐릭터 얼굴 고정)**, **Reference Edit**, **Canvas**를 지원합니다. 자세한 활용법은 [《Mac에서 Ideogram 4.6 Dev 오프라인 실행 가이드》](https://phosphene.video/ko/blog/ideogram-4-6-on-a-mac/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=ideogram-46)를 참고하세요.
- **Ming-Image 0.2 Design (`16 GB+` / `24 GB+`, MIT 오픈소스):** 별도의 배경 제거('누끼 따기') 후처리 없이 **처음부터 깨끗한 4채널 투명 배경(RGBA PNG)** 스티커, 자막 오버레이 그래픽, UI 아이콘, 일러스트를 직접 출력합니다. MIT 라이선스로 상업적 활용이 자유롭습니다.
- **FLUX.2 [klein](`16 GB+`) 및 FLUX 3 Klein(5.2.11부터 `16 GB` 최대 `768×768` + 참조 1장 / `24 GB+` 전 해상도 + 참조 최대 10장):** Black Forest Labs의 고속 텍스트·레퍼런스 이미지 생성 엔진입니다.
- **Reference Edit (Qwen-Image-Edit, `24 GB+`):** 최대 3장의 참조 이미지를 결합해 의상·배경·조명을 자연스럽게 합성합니다.

<p align="center">
  <img src="assets/readme/h3_image_combine.webp" alt="Mac 로컬에서 거리 사진과 인물 사진을 한 장의 자연스러운 스트리트 포토로 합성하는 이미지 편집 예시" width="100%">
</p>

### 3. 37초 오프라인 AI 작곡과 한국어 TTS 더빙: [ACE Music](https://acemusic.ai) V1 Flash, YuE2, Qwen3-TTS

- **Music Studio 듀얼 로컬 음악 엔진 무료 내장:**
  - **[ACE Music](https://acemusic.ai) V1 Flash (TimeDomain, Inc.):** 5.2.9부터 4-bit Apple MLX로 네이티브 포팅되었습니다. M4 Max(64 GB) 기준 보컬과 편곡이 포함된 90초 분량의 노래를 단 **약 37초**(피크 통합 메모리 **5.6 GB**) 만에 오프라인으로 완성하며, 기존 YuE2(약 91초 / 12.2 GB) 대비 **약 2.4배 빠르고 메모리 사용량은 절반 이하**입니다(앱 내 Standard 약 1분, Best 최대 3분 곡 지원).
    - *다운로드 및 라이선스 안내:* 포스핀(Phosphene)은 ACE 가중치를 자체 재배포하지 않으며, 앱에서 최초 1회 TimeDomain 라이선스에 동의하면 공식 배포원으로부터 약 10.7 GB 모델을 직접 내려받습니다. **18 GB 이상** 통합 메모리를 탑재한 Apple Silicon Mac을 지원합니다*(참고: 18 GB 구간은 18 GB 메모리 예산으로 제한한 M4 Max 환경에서 검증되었으며, 실제 18 GB 물리 기기에서는 아직 별도 검증 전입니다)*. 계열사 합산 연 매출 미화 50만 달러 미만인 개인 크리에이터와 팀은 생성한 음원을 유튜브·상업 콘텐츠에 활용할 수 있습니다(독립 음악 생성 서비스 제공, 타 AI 모델 학습, 실존 가수 모방 제외). 무손실 비교 샘플은 [《Mac에서 ACE Music vs YuE2 오프라인 AI 작곡 실측 비교》](https://phosphene.video/ko/blog/ace-music-vs-yue2-on-a-mac/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=ace-vs-yue2)에서 바로 들어보실 수 있습니다.
  - **YuE2 (`16 GB+`):** 모든 16 GB 이상 Apple Silicon Mac에서 구동되며, **노래 커버(Cover)**, **스타일 LoRA 적용**, **악보(Sheet Music) 변환** 기능을 제공합니다.
- **한국어 음성 합성 Speech (Qwen3-TTS, `16 GB+`):** 한국어(`KO`), 영어, 일본어, 중국어 등 10개 언어를 지원하는 오프라인 TTS 엔진으로, 9종의 기본 보이스와 자연어 감정·톤 디렉팅 및 사용자 보유 음원 기반 저장 보이스(`24 GB+`)를 지원합니다.
- **립싱크(Lip-sync):** Music Studio에서 만든 보컬 트랙이나 Qwen3-TTS 한국어 대사를 LTX-2.5에 전달해 이미지 속 오리지널 캐릭터가 노래하거나 말하도록 연출할 수 있습니다.

<p align="center">
  <img src="assets/readme/neon_mile.webp" alt="밤길 운전 중 노래하는 인물 클립, Music Studio 로컬 작곡과 립싱크로 제작" width="49%">
  <img src="assets/readme/bust_sings.webp" alt="노래하는 대리석 흉상, Mac 로컬에서 LTX-2.5 립싱크로 제작" width="49%">
</p>

### 4. 원테이크 롱샷(One Shot), AI 스토리보드 & 타임라인 편집기(Editor)

- **One Shot:** 컷 전환 없이 30초에서 최대 2분 길이의 연속 원테이크 장면을 생성합니다.
- **Storyboard:** 한 줄 시놉시스로 샷 리스트를 자동 구성하고, 저해상도 프리뷰로 구도를 빠르게 확인한 뒤 마음에 드는 컷만 고화질로 본 렌더링하거나 음악 비트에 맞춘 뮤직비디오 컷 편집을 자동화합니다.
- **내장 멀티트랙 Editor & NLE 연동:** 컷 편집, J-Cut / L-Cut, 배경음악·환경음 믹싱, 로컬 자동 자막(Smart Captions)을 지원하며, 완성된 타임라인을 **Final Cut Pro / DaVinci Resolve(다빈치 리졸브) / Premiere Pro / After Effects** 워크플로로 매끄럽게 넘길 수 있습니다.
- **세로형 쇼츠·릴스 리프레임(Make it vertical):** 가로 영상을 유튜브 쇼츠·인스타그램 릴스용 `9:16`, `4:5`, `1:1` 비율로 손쉽게 변환합니다.

<p align="center">
  <img src="assets/readme/app_editor.webp" alt="포스핀 Phosphene 내장 멀티트랙 타임라인 편집기: 비디오, 대사, 음악, 효과음을 한 타임라인에서 편집" width="100%">
</p>

### 5. 로컬 캐릭터 LoRA 학습 (`24 GB+`)

직접 제작하거나 권리를 보유한 캐릭터 이미지 15~50장만으로 내 Mac 안에서 전용 캐릭터 LoRA를 학습할 수 있습니다(로컬 Gemma 모델이 캡션을 자동 생성). 여러 LTX-2.5 샷에서 동일한 캐릭터 일관성을 유지할 때 유용합니다.

### 참고: MiniMax H3(Hailuo H3) 및 지역별 모델 라이선스 안내

포스핀(Phosphene) 코드베이스는 MiniMax H3(Hailuo H3) 비디오 및 MiniMax-H3-Image 엔진도 함께 지원하지만, **MiniMax H3 업스트림 모델 라이선스는 대한민국, 미국, EU, 영국을 허용 지역에서 제외**합니다. 앱은 각 제한 모델의 최초 다운로드 전 라이선스 전문을 투명하게 고지하며, 한국 사용자분들은 지역 제한이 없는 **LTX-2.5, Ideogram 4.6 Dev, Ming-Image 0.2 Design(MIT), [ACE Music](https://acemusic.ai) V1 Flash, YuE2, Qwen3-TTS, Qwen-Image-Edit, FLUX 3 Klein** 스택만으로 영상·썸네일·투명 그래픽·음악·한국어 더빙 전 과정을 100% 로컬에서 완주하실 수 있습니다.

## Mac 하드웨어 및 통합 메모리 요구 사양

Apple Silicon(M1~M6 시리즈: MacBook Air, MacBook Pro, iMac, Mac mini, Mac Studio, Mac Pro)이 탑재된 모든 Mac에서 실행됩니다. 앱이 현재 Mac의 칩과 통합 메모리를 자동 감지해 안정적으로 돌아가는 프리셋만 깔끔하게 표시합니다.

| 통합 메모리(RAM) | 한국에서 로컬 실행 가능한 주요 워크플로 |
| --- | --- |
| **16 GB** | **LTX-2.5 `1024×576` 5초 사운드 포함 AI 영상**(5.2.11 신규, 피크 ~5.7 GB), **Ideogram 4.6 Dev**(5.2.11 신규: 참조 최대 4장 + 로컬 Magic Prompt), **FLUX 3 Klein**(5.2.11 신규: 최대 `768×768` + 참조 1장), Ming-Image 0.2 Design(`1 MP` 투명 PNG), FLUX.2 [klein], YuE2 작곡·커버(5.2.10 저메모리 중단 수정), Qwen3-TTS 한국어 더빙 |
| **18 GB** | **[ACE Music](https://acemusic.ai) V1 Flash** 초고속 로컬 AI 작곡 추가 해금(피크 ~5.6 GB) |
| **24 GB** | **LTX-2.5 풀사이즈 `1280×704` 5초 Standard 영상**(5.2.11 신규, 기존 48 GB), **FLUX 3 Klein 전 해상도 + 참조 최대 10장**(기존 32 GB), Ideogram 4.6 Ultra, **Ming-Image `4 MP`** 고해상도 투명 PNG, Qwen-Image-Edit, 로컬 캐릭터 LoRA 학습 해금 *(5.2.8–5.2.11 저메모리 한도는 해당 메모리 예산으로 제한한 M4 Max 실측 기준)* |
| **32 – 36 GB** | 다중 레퍼런스 이미지 편집 여유 메모리 확보 및 장시간 연속 큐 렌더링 쾌적 구동 |
| **48 – 64 GB** | **LTX-2.5 풀사이즈 및 Pro 네이티브 1080p** 고화질 영상, 다중 키프레임·장시간 연장, High 프리셋 캐릭터 LoRA 학습 해금 |
| **96 GB 이상** | 초대형 해상도 키프레임 및 최장 연장 제한 해제(`120 GB+` 무제한) |

**저장 공간 및 외장 SSD 지원:** 앱 설치 시 모든 모델을 한꺼번에 내려받지 않으며(여유 공간 약 18 GB부터 시작 가능), 필요한 엔진만 선택해 다운로드합니다. **외장 Thunderbolt / USB-C SSD에 모델 라이브러리를 두고 구동하는 구성을 기본 지원**하므로 256 GB / 512 GB 내장 SSD Mac mini나 MacBook에서도 용량 부담 없이 사용할 수 있습니다.

### 한국어 Mac 하드웨어 구매 & 비교 가이드

- [로컬 AI 영상·이미지·음악용 Mac 추천 총정리 (2026년 4,708대 실측 벤치마크)](https://phosphene.video/ko/blog/best-mac-for-local-ai-video/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=mac-overview)
- [로컬 AI용 Mac mini 추천 가이드 (M4 / M4 Pro / M5 Pro / M6 메모리별 실측)](https://phosphene.video/ko/blog/best-mac-mini-for-local-ai/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=mac-mini)
- [로컬 AI용 MacBook Pro 및 MacBook Air 추천 가이드 (2026)](https://phosphene.video/ko/blog/best-macbook-for-local-ai/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=macbook)
- [로컬 AI용 Mac Studio 추천 가이드 (M4 Max vs M3 Ultra vs M5 Max / Ultra)](https://phosphene.video/ko/blog/best-mac-studio-for-local-ai/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=mac-studio)
- [로컬 AI 이미지·오디오·음악 작업용 Mac 추천 가이드](https://phosphene.video/ko/blog/best-mac-for-ai-images-audio-music/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=mac-media)
- [Mac에서 포스핀 Phosphene vs Draw Things vs LTX Desktop vs ComfyUI 비교](https://phosphene.video/ko/blog/phosphene-vs-draw-things-ltx-desktop-comfyui-mac/?utm_source=github&utm_medium=readme-ko&utm_campaign=blog&utm_content=vs-all)

## 설치 방법

**방법 1: 네이티브 Mac 앱 (권장)**
[포스핀 Phosphene Mac용 무료 다운로드(`.dmg`)](https://phosphene.video/ko/download/?utm_source=github&utm_medium=readme-ko&utm_campaign=install&utm_content=mac-app)에서 앱을 받아 `응용 프로그램(Applications)` 폴더로 드래그해 실행한 뒤 원하는 모델을 선택하세요. 자동 업데이트와 기존 Pinokio 모델 폴더 자동 인식을 지원합니다.

**방법 2: Pinokio 원클릭 설치**
1. 무료 로컬 AI 런처 [Pinokio](https://pinokio.computer)를 설치합니다.
2. **Discover → Download from URL**을 열고 `https://github.com/mrbizarro/phosphene`을 붙여넣습니다.
3. **Install** 완료 후 **Start**를 누르면 스튜디오가 열립니다.

자세한 디스크 구성과 문제 해결은 [한국어 설치 문서](https://phosphene.video/ko/docs/install/?utm_source=github&utm_medium=readme-ko&utm_campaign=docs&utm_content=install) 또는 수동 설치 가이드 [`docs/MANUAL_INSTALL.md`](docs/MANUAL_INSTALL.md)를 확인하세요.

## AI 에이전트(MCP 서버), CLI 및 로컬 HTTP API

포스핀(Phosphene)의 모든 생성 엔진은 로컬 `127.0.0.1` HTTP API([`docs/API.md`](docs/API.md))로 열려 있으며, 외부 의존성이 없는 표준 stdio **MCP Server**([Glama MCP 디렉터리](https://glama.ai/mcp/servers/mrbizarro/phosphene) 라이선스·보안·툴 품질 **AAA 등급**)를 기본 내장하고 있어 **Claude Code**, **Codex**, **Cursor**, **Google Antigravity** 등 어떤 MCP 클라이언트에서도 바로 호출할 수 있습니다.

```bash
python3 agents/phosphene_cli.py mcp-config   # 현재 설치 경로에 맞는 정확한 MCP 설정 출력
claude mcp add phosphene -- python3 /path/to/phosphene/agents/phosphene_mcp.py
npx skills add mrbizarro/phosphene-skills    # 선택: Claude Code / Codex / Cursor용 에이전트 스킬 설치
```

자세한 연동 방법은 [AI 에이전트 & MCP 도구 한국어 문서](https://phosphene.video/ko/docs/agent-tools/?utm_source=github&utm_medium=readme-ko&utm_campaign=docs&utm_content=agent-tools) 및 한국어 LLM 컨텍스트 피드 [`/llms-ko.txt`](https://phosphene.video/llms-ko.txt)를 참고하세요.

## 실제 Apple Silicon Mac 벤치마크 (4,708대 Mac · 165,498회 렌더링)

아래 표는 **4,708대의 실제 Apple Silicon Mac에서 측정된 165,498회 동일 조건 렌더링 중앙값(`p50`)** 요약입니다(익명 선택 해제 가능 텔레메트리 기준, 엔진별 최초 콜드 로드 제외; 전체 CC-BY-4.0 공개 데이터셋은 [Hugging Face](https://huggingface.co/datasets/Mrbizarro/apple-silicon-mlx-video-benchmarks)에 공개되어 있습니다).

| Apple Silicon 칩 | 상대 속도 지수 (M4 Max = 1.00×) | LTX-2.5 5초 576p Standard (사운드 포함) |
| --- | ---: | ---: |
| **M5 Ultra** | **4.33×** | **50초** |
| **M5 Max** | **2.45×** | **1분 20초** |
| **M3 Ultra** | **1.67×** | **1분 55초** |
| **M5 Pro** | **1.45×** | **2분 30초** |
| **M4 Max** | **1.00×** | **3분 20초** |
| **M6** | **0.76×** | **4분 35초** |
| **M4 Pro** | **0.57×** | **6분 00초** |
| **M1 Max** | **0.51×** | **5분 40초** |

또한 **M4 Max(64 GB)** 기준: **[ACE Music](https://acemusic.ai) V1 Flash** 90초 보컬 곡 생성은 약 **36.5~39.7초**(피크 메모리 **5.6 GB**), **Ideogram 4.6 Dev** 표준 타이포그래피·사진 생성은 약 **1분 20초**, **Ming-Image 0.2 Design** `1 MP` 투명 배경 RGBA PNG 생성은 무료 **96초** / Pro **43초**입니다. 20종 전체 칩과 메모리 조합별 상세 데이터는 [실시간 Apple Silicon 벤치마크 표](https://phosphene.video/ko/benchmarks/?utm_source=github&utm_medium=readme-ko&utm_campaign=benchmarks&utm_content=speed-section)에서 확인할 수 있습니다.

## 무료 버전과 Pro 버전

포스핀(Phosphene)은 MIT 라이선스 오픈소스이며 영구 무료입니다. **LTX-2.5, Ideogram 4.6 Dev, Ming-Image 0.2 Design, [ACE Music](https://acemusic.ai) V1 Flash, YuE2, Qwen3-TTS 등 핵심 기능의 90% 이상과 모든 신규 모델 포팅이 무료 버전에 기본 포함됩니다.**

선택형 **Phosphene Pro**는 지속적인 신규 MLX 모델 포팅과 실제 Mac 테스트 팜 운영을 후원하는 구독 플랜으로, 렌더링 가속 프리셋(예: LTX-2.5 약 25% 속도 향상 및 고해상도 네이티브 1080p, Ming-Image 2배 이상 가속, 세로 리프레임 AI 확장 등)과 **Phosphene Remote(iPhone 원격 제어 앱)** 및 우선 지원을 제공합니다. 자세한 비교는 [요금제 및 가속 벤치마크 안내](https://phosphene.video/ko/pricing/?utm_source=github&utm_medium=readme-ko&utm_campaign=pricing&utm_content=pro-section#plans)를 확인하세요.

## 자주 묻는 질문 (FAQ)

**정말 무료이고 인터넷을 끊어도 오프라인으로 작동하나요?**
네. 크레딧 제한, 강제 워터마크, 건당 요금이 전혀 없습니다. 원하는 모델 가중치를 처음 한 번 내려받은 뒤에는 Wi-Fi를 완전히 끄고 비행기 모드에서도 영상, 이미지, 노래, 한국어 음성을 생성할 수 있습니다.

**16 GB 메모리의 MacBook Air나 Mac mini M4에서도 쓸 수 있나요?**
네. 5.2.11부터 16 GB 통합 메모리에서도 LTX-2.5 `1024×576` 사운드 포함 영상(피크 약 5.7 GB), Ideogram 4.6 Dev(참조 최대 4장 + Magic Prompt), FLUX 3 Klein(`768×768` + 참조 1장), Ming-Image `1 MP` 투명 PNG, YuE2 작곡, Qwen3-TTS 한국어 더빙이 모두 돌아갑니다. 18 GB부터 ACE Music V1 Flash가 열리고, 24 GB부터는 풀사이즈 `1280×704` LTX-2.5 영상과 전 해상도 10참조 FLUX 3 및 캐릭터 LoRA 학습까지 열립니다.

**동명의 iOS 사진 필터 앱이나 macOS 배경화면 유틸리티와 같은 앱인가요?**
아닙니다. **포스핀 Phosphene**(공식 사이트 `phosphene.video`, 오픈소스 저장소 `github.com/mrbizarro/Phosphene`)은 Apple MLX 기반으로 Apple Silicon Mac에서 AI 영상·이미지·음성·음악 모델을 오프라인 구동하는 네이티브 크리에이티브 스튜디오이며, 동명의 모바일 카메라/배경화면 앱과는 무관합니다.

## 프라이버시 및 보안

어떠한 프롬프트, 이미지, 오디오, 비디오, 파일명도 사용자 Mac 밖으로 전송되지 않습니다. 스튜디오 서버는 로컬 루프백 주소(`127.0.0.1`)에서만 대기합니다(외부 공용 네트워크에 노출하지 마세요). 네트워크 연결은 앱 업데이트 확인 또는 사용자가 Hugging Face / CivitAI / 공식 배포원에서 모델을 직접 다운로드할 때만 발생합니다. 익명 하드웨어·렌더링 시간 통계는 설정(Settings)에서 언제든 한 번에 끌 수 있으며 수집 항목은 [`docs/ANALYTICS.md`](docs/ANALYTICS.md)에 투명하게 공개되어 있습니다. [이용 정책](https://phosphene.video/ko/acceptable-use/?utm_source=github&utm_medium=readme-ko&utm_campaign=acceptable-use&utm_content=privacy-section) 및 [개인정보 처리방침](https://phosphene.video/ko/privacy/?utm_source=github&utm_medium=readme-ko&utm_campaign=privacy&utm_content=privacy-section)을 참고하세요.

## 감사의 글 및 라이선스

- Lightricks (LTX-Video 2.x) 및 @dgrauet (`ltx-2-mlx`)
- Apple ML Research (MLX 프레임워크)
- Ideogram AI (Ideogram 4.6 Dev), Ant Group / inclusionAI (Ming-Image 0.2 Design, MIT), Black Forest Labs (FLUX 3 Klein / FLUX.2 [klein]) 및 @filipstrand (`mflux`)
- Qwen 팀 (Qwen-Image-Edit 및 Qwen3-TTS) 및 `mlx-audio`
- [ACE Music](https://acemusic.ai) V1 Flash (TimeDomain, Inc.)
- Multimodal Art Projection (YuE2) 및 @vanch007 (MLX 포트)
- MiniMax (Hailuo H3 및 MiniMax-H3-Image), LightX2V, TaoLive, Pika Labs, Pruna AI
- `mlx-community` (Gemma on MLX) 및 @cocktailpeanut (Pinokio)

포스핀(Phosphene) 앱 코드는 **MIT 라이선스**로 배포됩니다. 개별 AI 모델 가중치는 본 저장소에 포함되지 않으며 각 업스트림 모델 라이선스를 따릅니다(상업적 활용 전 [`LICENSES`](LICENSES) 디렉터리 및 앱 내 라이선스 안내를 확인하세요).

<p align="center"><sub><a href="https://phosphene.video/ko/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=home&amp;utm_content=footer">phosphene.video/ko</a> · <a href="https://phosphene.video/ko/download/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=download&amp;utm_content=footer">Mac용 무료 다운로드</a> · <a href="https://phosphene.video/ko/docs/?utm_source=github&amp;utm_medium=readme-ko&amp;utm_campaign=docs&amp;utm_content=footer">한국어 문서</a> · <a href="https://phosphene.video/llms-ko.txt">llms-ko.txt</a></sub></p>
