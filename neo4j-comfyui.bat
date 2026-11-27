@ECHO OFF
rem Project 'comfyui' - entry point for this project's own Neo4j instance.
rem service = neo4j-comfyui
rem home    = D:\app\comfyui\neo4j-comfyui
rem data    = D:\app\comfyui\neo4j-comfyui\data
rem ports   = bolt 7690 / http 7477
rem   (moved off 7688/7475, which the 'gllm' instance already owns)
rem AUTH IS ENABLED on this instance - connect with a username and password,
rem e.g.   cypher-shell -a bolt://127.0.0.1:7690 -u neo4j -p <your-password>
rem browser = http://127.0.0.1:7477/browser/
rem usage   = <this file> [status|start|stop|restart|console]     default: status
rem (keep this file ASCII-only, and avoid cmd metacharacters in echoed text:
rem  cmd.exe decodes .bat with the OEM code page and treats & as a separator)
call "D:\app\neo4j\neo4j-project.bat" comfyui %*
