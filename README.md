Draw & Guess (Realtime)

## 로컬 실행
```
npm install
npm start
# http://localhost:3000
```

## Render 배포(쉬운 방법)
1) 이 폴더를 Git 저장소에 푸시
2) Render 대시보드 → New → Web Service → Git 연동
3) Root: `drawguess-rt/`, Build Command: `npm install`, Start Command: `npm start`
4) 완료 후 제공된 URL 접속

## Docker 배포(범용)
```
docker build -t drawguess-rt ./drawguess-rt
docker run -p 3000:3000 -e PORT=3000 drawguess-rt
# http://localhost:3000
```

## 환경변수
- PORT: 기본 3000
- NODE_ENV: production 권장


