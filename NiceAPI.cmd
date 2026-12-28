@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if exist "%~dp0niceapi.exe" (
  "%~dp0niceapi.exe"
  if errorlevel 1 pause
  exit /b
)
if exist "%~dp0target\release\niceapi.exe" (
  "%~dp0target\release\niceapi.exe"
  if errorlevel 1 pause
  exit /b
)
set "NICE_NODE=node"
if exist "%~dp0runtime\node.exe" set "NICE_NODE=%~dp0runtime\node.exe"
"%NICE_NODE%" --env-file-if-exists=.env src/main.js
if errorlevel 1 pause
