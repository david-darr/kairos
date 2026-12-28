@echo off
rem kairos - Kairos in the terminal. The installer puts this in the install
rem folder; in a source checkout it runs from cli\. It uses the app's bundled
rem Python, then the checkout's .venv, then python on PATH.
rem Every file it starts is named by its full path: nothing is looked for in
rem the folder the person stands in.
setlocal
call :home
set "PY="
if defined KAIROS_PYTHON set "PY=%KAIROS_PYTHON%"
if not defined PY if exist "%KAIROS_CLI_HOME%runtime\python.exe" set "PY=%KAIROS_CLI_HOME%runtime\python.exe"
if not defined PY if exist "%KAIROS_CLI_HOME%resources\backend\runtime\python.exe" set "PY=%KAIROS_CLI_HOME%resources\backend\runtime\python.exe"
if not defined PY if exist "%KAIROS_CLI_HOME%..\runtime\python.exe" set "PY=%KAIROS_CLI_HOME%..\runtime\python.exe"
if not defined PY if exist "%KAIROS_CLI_HOME%..\.venv\Scripts\python.exe" set "PY=%KAIROS_CLI_HOME%..\.venv\Scripts\python.exe"
rem Looked for from here: an empty entry in PATH means the current folder.
if not defined PY (
  pushd "%KAIROS_CLI_HOME%"
  for %%P in (python.exe python.bat) do if not defined PY set "PY=%%~$PATH:P"
  popd
)
if not defined PY (
  echo kairos: Python was not found. 1>&2
  endlocal & exit /b 1
)
set "CLI_DIR=%KAIROS_CLI_HOME%"
if exist "%KAIROS_CLI_HOME%resources\backend\cli\start.py" set "CLI_DIR=%KAIROS_CLI_HOME%resources\backend\cli\"
if not defined KAIROS_APP_EXE if exist "%KAIROS_CLI_HOME%Kairos.exe" set "KAIROS_APP_EXE=%KAIROS_CLI_HOME%Kairos.exe"
"%PY%" -E -X utf8 "%CLI_DIR%start.py" %*
endlocal & exit /b %ERRORLEVEL%

rem Asked in a call: for a command typed in quotes, only there does Windows
rem name this file's own folder and not the current one.
:home
set "KAIROS_CLI_HOME=%~dp0"
exit /b
