import io
import os
import unittest
import zipfile

from app import create,submit
from engine import Image, Index, crop, filters, jpeg, row

import numpy as np

def source(head):
    im=Image.new("RGB",(100,100),"blue")
    im.paste(head,(0,0,100,30))
    buf=io.BytesIO()
    im.save(buf,"PNG")
    return buf.getvalue()

class Fake:
    def encode(self,images=None,text=None):
        return np.array([[1.,0.]]*len(images or [text]))

class Tests(unittest.TestCase):
    def setUp(self):
        self.idx=Index(Fake())
        self.data=jpeg(Image.new("RGB",(50,50),"red"))
        self.rows=[row(self.data,c,"2026-12-18T"+t) for c,t in
                   [("C2","16:00:00"),("C4","15:00:01"),("C1","15:00:00"),("C3","14:59:59")]]
        self.idx.insert(self.rows)
        app=create(self.idx)
        app.config["SERVER_NAME"]="127.0.0.1"
        self.client=app.test_client()
        self.client.environ_base.update(HTTP_HOST="127.0.0.1",HTTP_ORIGIN="http://127.0.0.1",HTTP_X_DESK="1")
    def test_boundary(self):
        self.assertEqual(len(self.idx.query("下午三点后背包")["hits"]),2)
        self.assertEqual(len(self.idx.query("15:00后背包",end="15:00:01")["hits"]),1)
        self.assertEqual(len(self.idx.query("C2背包",camera="C1")["hits"]),0)
        self.assertEqual(len(self.idx.query("背包",camera="C4",date="2026-12-19")["hits"]),0)
        self.assertEqual(len(self.idx.query("背包",start="15:00",end="15:00")["hits"]),1)
    def test_route(self):
        self.assertEqual([h["camera"] for h in self.idx.query(picture=self.data)["hits"]],["C3","C1","C4","C2"])
    def test_head_excluded(self):
        box=[0,.31,1,1]
        self.assertEqual(crop(source("red"),box,"yes"),crop(source("yellow"),box,"yes"))
        self.assertRaises(ValueError,crop,source("red"),box,"")
        self.assertRaises(ValueError,crop,source("red"),[0,0,2,2],"yes")
    def test_identity(self):
        for t in ["查这个人是谁","身份","按人脸搜","姓名"]:
            self.assertRaises(ValueError,filters,t)
    def test_export(self):
        res=self.client.post("/export",data={"id":[r["id"] for r in self.rows]})
        self.assertEqual(res.status_code,200)
        with zipfile.ZipFile(io.BytesIO(res.data)) as archive:
            files=[k for k in archive.namelist() if k.endswith(".jpg")]
            self.assertEqual(len(set(files)),4)
            for k in files:
                self.assertEqual(archive.read(k),self.data)
                self.assertFalse(Image.open(io.BytesIO(archive.read(k))).getexif())
    def test_origin(self):
        self.assertEqual(self.client.post("/library",headers={"Origin":"https://example.org"}).status_code,403)
    def test_import(self):
        data=dict(approved="yes",stamp="2026-12-18T15:00:02",site="C3",box="0,.31,1,1")
        for _ in range(2):
            res=self.client.post("/insert",data={**data,"file":(io.BytesIO(source("red")),"source.png")})
            self.assertEqual(res.json["count"],5)
    @unittest.skipUnless(os.getenv("TEST_BOARD"),"requires disposable alert-board")
    def test_live_board(self):
        from http.client import HTTPConnection
        import json
        for order in ["07","09"]:
            result=submit(self.rows[1],order)
            self.assertEqual(result,submit(self.rows[1],order))
            c=HTTPConnection("127.0.0.1",int(os.environ["BOARD_PORT"]))
            c.request("GET","/api/alerts/"+result["event"])
            record=json.load(c.getresponse())
            self.assertEqual(record["state"],"pending")
            c.close()

class PhotoChecks(unittest.TestCase):
    def test_generated_rejected(self):
        self.assertRaises(ValueError,crop,source("red")+b"AIGC",[0,.31,1,1],"yes")

    def test_unapproved_auto(self):
        app=create(Index(Fake()))
        app.config["SERVER_NAME"]="127.0.0.1"
        res=app.test_client().post("/auto",headers={"Origin":"http://127.0.0.1","X-Desk":"1"})
        self.assertEqual(res.status_code,400)
