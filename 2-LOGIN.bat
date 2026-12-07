@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo ============================================
echo   Rota NPC - Login (so precisa 1 vez)
echo ============================================
echo.
echo Vai abrir uma janela do navegador (Brave, Chrome ou Edge).
echo 1) Faca login no PokeAFK
echo 2) FECHE essa janela do navegador quando terminar
echo.
python rota_npc.py login
echo.
echo Agora e so usar o 3-INICIAR.bat
pause
