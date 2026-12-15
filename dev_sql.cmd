@echo off
setlocal
set "MVN="
pushd "%~dp0" || exit /b 1
if defined MAVEN_HOME set "MVN=%MAVEN_HOME%\bin\mvn.cmd"
if not defined MVN for %%I in (mvn.cmd) do set "MVN=%%~$PATH:I"
if not defined MVN for /f "delims=" %%I in ('powershell.exe -NoProfile -Command "Get-ChildItem -LiteralPath 'HKLM:\Software\JetBrains\IntelliJ IDEA' -ErrorAction SilentlyContinue | Sort-Object PSChildName -Descending | ForEach-Object { Get-ChildItem -Path ($_.GetValue('') + '\plugins\maven*\lib\maven3\bin\mvn.cmd') -ErrorAction SilentlyContinue } | Select-Object -First 1 -ExpandProperty FullName"') do set "MVN=%%I"
if not defined MVN (
    echo Maven not found. Set MAVEN_HOME or add mvn.cmd to PATH. 1>&2
    popd
    exit /b 1
)
if /i "%~1"=="install" goto install
call "%MVN%" -q -B -ntp clean process-classes
if errorlevel 1 (
    popd
    exit /b 1
)
set "JAVA=java"
if defined JAVA_HOME set "JAVA=%JAVA_HOME%\bin\java.exe"
"%JAVA%" -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -Dorg.jooq.no-logo=true -Dorg.jooq.no-tips=true -cp "target\classes;target\dependency\*" dev.sqltool.DatabaseTool %*
goto finish
:install
call "%MVN%" -B -ntp clean install
:finish
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
