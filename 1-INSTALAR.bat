@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo ============================================
echo   Rota NPC - Instalacao (so precisa 1 vez)
echo ============================================
echo.
python --version >nul 2>&1
if errorlevel 1 (
  echo [ERRO] Python nao encontrado.
  echo Instale em https://www.python.org/downloads/
  echo e MARQUE a opcao "Add Python to PATH" na instalacao.
  echo Depois rode este arquivo de novo.
  echo.
  pause
  exit /b 1
)
echo Instalando o Playwright...
python -m pip install --upgrade playwright
if errorlevel 1 (
  echo [ERRO] Falha ao instalar o Playwright.
  pause
  exit /b 1
)
echo.
echo Instalacao concluida! Agora rode o 2-LOGIN.bat
echo.
pause
