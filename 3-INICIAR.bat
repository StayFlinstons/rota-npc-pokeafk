@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo ============================================
echo   Rota NPC - PokeAFK
echo ============================================
echo.
echo NAO feche esta janela preta enquanto estiver usando.
echo Para encerrar, feche a janela do navegador.
echo.
python atualizar.py
echo.
python rota_npc.py
if errorlevel 1 pause
