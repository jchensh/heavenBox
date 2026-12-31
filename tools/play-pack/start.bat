@echo off
title Embercrown Royale
if not exist "%~dp0serve.ps1" (echo Please unzip the whole package first, then run start.bat again. & pause & exit /b 1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1"
if not "%errorlevel%"=="0" pause
