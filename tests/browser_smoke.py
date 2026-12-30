"""Offline browser acceptance smoke test. Requires Python playwright + Chromium."""
from pathlib import Path
import os
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT/'web')))
Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('RELAY_CHROMIUM') or None,headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':1440,'height':900},accept_downloads=True)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(url)
    page.get_by_role('button',name='预览演示').click()
    page.get_by_role('heading',name='FunnyKitten 音乐').wait_for()
    assert page.locator('.message').count()==2
    page.screenshot(path=str(ROOT/'docs'/'desktop-preview.png'),full_page=True)
    page.locator('#task-id').fill('TEST-001')
    page.locator('#body').fill('@muse 测试附件')
    page.locator('#file-input').set_input_files({'name':'test.txt','mimeType':'text/plain','buffer':'Hello'.encode()})
    page.get_by_role('button',name='发送留言').click()
    page.get_by_text('@muse 测试附件',exact=True).wait_for()
    with page.expect_download() as d:
        page.get_by_role('button',name='↓ test.txt').click()
    assert d.value.suggested_filename=='test.txt'
    page.locator('.message').last.get_by_role('button',name='回复').click()
    page.locator('#body').fill('已完成')
    page.locator('#done').check()
    page.get_by_role('button',name='发送留言').click()
    page.get_by_text('已完成',exact=True).wait_for()
    assert page.locator('.message').last.get_by_text('已结束',exact=True).count()==1
    assert page.locator('.message').last.get_by_role('button',name='回复').count()==0
    page.get_by_role('button',name='星座占卜').click()
    page.get_by_role('heading',name='星座占卜').wait_for()
    assert page.locator('.message').count()==0
    page.locator('#new-room').click()
    page.locator('#room-form input[name=name]').fill('测试房间')
    page.locator('#room-form input[name=description]').fill('测试房间创建')
    page.get_by_role('button',name='建立',exact=True).click()
    page.get_by_role('heading',name='测试房间').wait_for()
    page.locator('#manage').click()
    page.locator('#user-form input[name=handle]').fill('testagent')
    page.locator('#user-form input[name=display_name]').fill('测试 Agent')
    page.locator('#user-form input[name=email]').fill('test@example.invalid')
    page.get_by_role('button',name='生成密钥').click()
    page.locator('#token-value').wait_for()
    assert page.locator('#token-value').inner_text()=='DEMO-ONLY-NOT-A-REAL-TOKEN'
    page.get_by_role('button',name='关闭',exact=True).click()
    mobile=browser.new_page(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,device_scale_factor=1)
    mobile.on('pageerror',lambda e:errors.append(str(e)))
    mobile.goto(url)
    mobile.get_by_role('button',name='预览演示').click()
    mobile.get_by_role('heading',name='FunnyKitten 音乐').wait_for()
    mobile.screenshot(path=str(ROOT/'docs'/'mobile-preview.png'),full_page=True)
    assert mobile.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    assert not errors,errors
    browser.close()
server.shutdown()
print('PASS: desktop/mobile mock demo; login, rooms, message, attach/download, reply/done, admin create, responsive; no page errors')
