@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
title Rota NPC - Contas
python atualizar.py
python rota_npc.py menu
