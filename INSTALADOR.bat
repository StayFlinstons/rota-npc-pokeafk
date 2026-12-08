@echo off
setlocal
cd /d "%~dp0"
title Rota NPC - Instalador
echo ============================================
echo   Rota NPC - PokeAFK : Instalador
echo ============================================
echo.
echo O macro vai ser baixado para ESTA pasta:
echo   %CD%
echo.
echo (Se nao for aqui que voce quer, feche esta janela,
echo  mova o INSTALADOR.bat para a pasta certa e abra de novo.)
echo.
pause
echo.
echo Baixando os arquivos do GitHub...
set "RN_ZIP=%TEMP%\rota-npc-%RANDOM%.zip"
set "RN_TMP=%TEMP%\rota-npc-%RANDOM%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest 'https://github.com/StayFlinstons/rota-npc-pokeafk/archive/refs/heads/main.zip' -OutFile $env:RN_ZIP -UseBasicParsing; Expand-Archive -LiteralPath $env:RN_ZIP -DestinationPath $env:RN_TMP -Force; $src = Get-ChildItem -LiteralPath $env:RN_TMP -Directory | Select-Object -First 1; $fora = @('README.md','.gitignore','.gitattributes','INSTALADOR.bat'); Get-ChildItem -LiteralPath $src.FullName -File | Where-Object { $fora -notcontains $_.Name } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination . -Force; Write-Host ('  baixado: ' + $_.Name) }; Remove-Item -LiteralPath $env:RN_ZIP, $env:RN_TMP -Recurse -Force"
if errorlevel 1 (
  echo.
  echo [ERRO] Nao consegui baixar. Confira a internet e tente de novo.
  echo Ou baixe o ZIP em: https://github.com/StayFlinstons/rota-npc-pokeafk
  echo.
  pause
  exit /b 1
)
if not exist "1-INSTALAR.bat" (
  echo [ERRO] O download veio incompleto. Tente de novo.
  pause
  exit /b 1
)
echo.
echo Arquivos baixados! Agora vou instalar o que o macro precisa.
echo.
call "%~dp01-INSTALAR.bat"
