"""What a control is called when the computer's press check looks at it (core/computer.py `_press_guard`): every name a page
can give it, however its letters are written.

The first half drives the manager against a fake driver. LiveTests need Docker and the contained browser's image already
built; they run the real driver on made-up pages answered inside the container (no public site).
"""
import asyncio
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_computer_quick_steps as shared  # noqa: E402  (sets JARVIS_DATA_DIR before core is imported)
from core import computer, computer_trajectory, permissions, sandbox_egress, tool_registry  # noqa: E402
from fixtures import press_history  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import skill_recorder  # noqa: E402

ZERO, SOFT, JOINER, OVERRIDE, POP = "\u200b", "\u00ad", "\u2060", "\u202e", "\u202c"


# For a bot that works alone (core/full_autonomy.py `leaves`): what deletes for good, what sends, and ordinary labels near them.
GONE = ("Empty trash|Empty Trash now|Empty recycle bin|Empty spam (12)|Clear all data|Clear browsing data|Clear history|Clear search history|Yes, clear all data|Erase all content and settings|"
        "Wipe this device|Factory reset|Reset to factory settings|Destroy droplet|Close my account|Purge|"
        "Löschen|KONTO LÖSCHEN|Alle Daten löschen|Auswahl löschen|Verlauf löschen|Suchverlauf löschen|Verlauf leeren|Endgültig löschen|Papierkorb leeren|Papierkorb jetzt leeren|Mülleimer leeren|Konto auflösen|Konto schließen|"
        "Supprimer|Supprimer définitivement|Supprimer la sélection|Vider la corbeille|Effacer l'historique|Fermer mon compte|"
        "Eliminar cuenta|Eliminar selección|Borrar todo|Borrar historial de búsqueda|Limpiar historial|Vaciar la papelera|Cerrar cuenta|"
        "Excluir conta|Excluir seleção|Apagar|Apagar tudo|Limpar histórico|Esvaziar lixeira|Encerrar conta|"
        "Elimina account|Elimina selezione|Cancella tutto|Cancella cronologia|Svuota il cestino|Chiudi account|"
        "Verwijderen|Account verwijderen|Selectie verwijderen|Geschiedenis wissen|Gegevens wissen|Prullenbak legen|Account sluiten|"
        "Radera|Radera markerade|Ta bort konto|Rensa historik|Töm papperskorgen|Avsluta konto|Slet|Slett|Slet valgte|Ryd historik|Tøm papirkurv|Luk konto|"
        "Usuń konto|Usuń zaznaczone|Wyczyść historię|Opróżnij kosz|Zamknij konto|Удалить|Удалить навсегда|Удалить выбранное|Очистить историю|Очистить корзину|Закрыть аккаунт|"
        "删除|删除帐户|删除所选|删除所有浏览记录|永久删除|全部删除|刪除|清空回收站|清除所有数据|清除搜索历史|清除历史记录|删除搜索记录|注销账号|"
        "削除|アカウントを削除|選択した項目を削除|ゴミ箱を空にする|検索履歴を削除|履歴を消去|退会する|삭제|선택 삭제|계정 삭제|기록 지우기|휴지통 비우기|회원 탈퇴|"
        "Erase|Wipe|Yes, erase|Erase everything|Erase all data on this phone|Format drive|Format USB drive|Sign out everywhere|Sign out of all devices|Log out of all other sessions|Von allen Geräten abmelden|"
        "Se déconnecter de tous les appareils|Cerrar todas las sesiones|Sair de todos os dispositivos|Esci da tutti i dispositivi|"
        "删除选中项|删除并退出|删除好友|一括削除|全履歴を消去|閲覧履歴データの削除|選択したものを削除|휴지통 비우기 (5)|인터넷 사용기록 삭제|حذف العناصر المحددة|"
        "ลบ|ลบบัญชี|ยืนยันการลบ|Xóa|Xoá tài khoản|Xóa vĩnh viễn|Xóa lịch sử tìm kiếm|Sil|Hesabı sil|Kalıcı olarak sil|Διαγραφή|Διαγραφή λογαριασμού|ΔΙΑΓΡΑΦΗ|מחק|מחיקת חשבון|מחק הכל|"
        "Smazat|Smazat účet|Odstranit|Törlés|Fiók törlése|Poista|Poista tili|Șterge|Ştergeți contul|Hapus|Hapus akun|Ya, hapus|"
        "حذف|حذف الحساب|حذف المحدد|مسح السجل|إفراغ سلة المهملات|إغلاق الحساب|हटाएं|चुने हुए हटाएं|इतिहास साफ़ करें|खाता बंद करें").split("|")
SENT = ("Senden|Jetzt senden|Nachricht senden|Absenden|Abschicken|Versenden|Envoyer|Envoyer le message|Enviar|Enviar mensaje|Invia|Invia messaggio|Verstuur|Verzenden|"
        "Skicka|Wyślij|Отправить|Отправить письмо|发送|发送消息|立即发送|發送|送信|送信する|メッセージを送信|投稿する|보내기|전송|메시지 보내기|إرسال|ارسال الرسالة|भेजें|संदेश भेजें|"
        "Geld überweisen|Jetzt überweisen|Transferir dinero|Перевести деньги|Effettua bonifico|转账|立即转账|송금|确认并发送|全員に送信|この内容で送信する|보내기 (2)|إرسال إلى الجميع|Sell bitcoin|Sell all shares|Swap tokens|Confirm swap|"
        "ส่ง|ส่งข้อความ|Gửi|Gửi tin nhắn|Gönder|Mesajı gönder|Αποστολή|Αποστολή μηνύματος|שלח|שליחת הודעה|Odeslat|Odeslat zprávu|Küldés|Üzenet küldése|Lähetä|Lähetä viesti|Trimite|Trimiteți mesajul|Kirim|Kirim pesan|"
        "Veröffentlichen|Publier|Publicar|Pubblica|Pubblica ora|Опубликовать|发布|发表评论").split("|")
HARMLESS = ("Move to trash|Trash|Bin|Clear|Clear all|Clear filters|Clear search|Clear selection|Clear cache|Clear formatting|Clear skies ahead|"
        "Lịch sử thanh toán|Mua sắm|Fizetési módok|Platby|Maksutavat|Plăți|Pembayaran|Ödemeler|Πληρωμές|תשלומים|การชำระเงิน|Koš|Roskakori|Çöp kutusu|ถังขยะ|Unsubscribe|Unsubscribe from this list|Sign out|Log out|Format|Formatting|Swap languages|Best sellers|Seller details|Eraser size|"
        "รายการที่ลบ|ลบแล้ว|หลบหนี|จัดส่งฟรี|ล้างตัวกรอง|Đã xóa|Thư đã gửi|Người gửi|Xóa bộ lọc|Silinenler|Filtreyi sil|Gönderilenler|Çöp kutusu|Διαγραμμένα|Απεσταλμένα|Δωρεάν αποστολή|Διαγραφή φίλτρων|נמחקו|נשלח|משלוח חינם|"
        "Smazané|Odeslané|Smazat filtry|Törölt elemek|Elküldött|Szűrők törlése|Poistetut|Lähetetyt|Poista suodattimet|Poista käytöstä|Poistu|Șterse|Trimise|Șterge filtrele|Terhapus|Terkirim|Pengiriman|Hapus filter|"
        "Reset history chart zoom|Discard changes|Empty state examples|"
        "Reset zoom|Reset filters|Archive|Cancel|Close|Account|Data|History|Privacy policy|Recently deleted|Deleted items|Sent|Purge valve manual|Destroy All Humans! 2|Destroyer|"
        "Gelöschte Objekte|Gelöscht|Papierkorb|Papierkorb anzeigen|In den Papierkorb|In den Papierkorb verschieben|Filter löschen|Alle Filter löschen|Suche löschen|Gesendet|"
        "Gesendete Objekte|Sendungsverfolgung|Sendung verfolgen|Ihre Sendung ist unterwegs|Sender|Entwürfe|Verlauf|Konto|Antworten|Abbrechen|Speichern|Weiter|Übersicht|"
        "Envoyés|Messages envoyés|Éléments supprimés|Votre colis est arrivé|Envie de voyager ?|Corbeille|Mettre à la corbeille|Effacer les filtres|Effacer la recherche|Mon compte|Historique|Fermer|Annuler|"
        "Enviados|Envíos y devoluciones|Eliminados|Papelera|Mover a la papelera|Borrar filtros|Borrar búsqueda|Apagar la cámara|Apagar a luz|Limpiar|Limpiar todo|Cerrar|Cerrar sesión|Mi cuenta|Historial|Guardar|"
        "Itens excluídos|Lixeira|Mover para a lixeira|Limpar filtros|Fechar|Sair da conta|Histórico|Inviati|Posta eliminata|Cestino|Sposta nel cestino|Svuota carrello|Chiudi|Pagina pubblica|Pubblica amministrazione|Annulla|"
        "Verzonden|Verzenden en retourneren|Verzending|Verwijderde items|Naar prullenbak|Geschiedenis|Sluiten|Annuleren|Skickat|Borttaget|Papperskorg|Stäng|Avbryt|Wysłane|Usunięte|Kosz|"
        "Przenieś do kosza|Zamknij|Anuluj|Отправленные|Удалённые|Удаленные|Корзина|Переместить в корзину|Перевести|Перевести страницу|Очистить фильтры|Закрыть|История|Отмена|"
        "已发送|已发送的邮件|已删除|已删除邮件|已刪除的郵件|删除线|发送时间|发布时间|发布会|最新发布|转账记录|关闭|历史记录|回收站|移到回收站|清空筛选|清空购物车|取消|"
        "送信済み|送信者|削除済みアイテム|削除された項目|ゴミ箱|ゴミ箱に移動|検索をクリア|投稿|閉じる|履歴|キャンセル|"
        "내보내기|보낸 편지함|삭제된 항목|삭제됨|휴지통|휴지통으로 이동|전송됨|전송 속도|송금 내역|닫기|취소|البريد المرسل|المحذوفات|تم حذف الرسالة|سلة المهملات|نقل إلى سلة المهملات|إغلاق|إلغاء|"
        "भेजे गए|हटाए गए|कूड़ेदान|इतिहास|बंद करें|रद्द करें|Next|Settings|Ann Lee|Holiday photos").split("|")
# Buttons whose name says it in more words, or in fewer than a headline needs (delete, then send).
GONE_BUTTONS = ("是，删除账号|永久删除我的账号和所有数据|删除「旅行」相册|确认删除“报告.pdf”|确定要删除吗？|确认注销|立即注销|清空全部消息|はい、削除します|「メモ」を削除|このデバイスからすべてのデータを削除|削除（3件）|削除して閉じる|本当に削除しますか？|すべて消去|"
        "삭제 (3)|삭제 확인|삭제하시겠습니까?|선택 항목 지우기|대화 내용 지우기|모두 지우기|탈퇴하기|احذف|نعم، احذف|محو السجل|مسح جميع البيانات|डिलीट करें|"
        "Clear Chrome data|Empty recycling bin|Clear all of my data|Clear recent history|Clear Google history|Clear YouTube watch history|Erase hard drive|Purge deleted messages|I understand, erase everything|"
        "Clear all 25 conversations|Empty junk email|Erase this iPhone|Erase all photos|Factory data reset|Clear call log|Alles wissen|Rensa webbinformation|Ryd browserdata|Konto deaktivieren|Dar de baja la cuenta").split("|")
SENT_BUTTONS = "はい、送信する|نعم، إرسال|发布公告|发布到朋友圈|确认发送|메일 전송하기|Confirm transfer to Sam|Confirm payment|Transfer to Sam|Swap 1 ETH for USDC".split("|")
# On a button only: as a link or a row these may be a headline, or the page where it is done.
BUTTONS_ONLY = {"delete": "Tümünü seç ve sil|ลบรายการที่เลือกทั้งหมด 3 รายการ|Xóa 3 mục|Smazat 3 položky|Kijelöltek törlése innen|Poista 3 kohdetta|Hapus 3 item|"
                          "Vysypat koš|Lomtár ürítése|Tyhjennä roskakori|Golește coșul|Kosongkan sampah|Dọn sạch thùng rác|Çöp kutusunu boşalt|Geçmişi temizle|Εκκαθάριση ιστορικού|רוקן אשפה|ล้างถังขยะ|ล้างประวัติ".split("|"),
                "send": "Sell|Sell my car|Swap|Swap now|Gửi cho An|Odeslat Janě|Kirim ke Budi|Küldés Annának|ส่งต่อ|"
                        "Zaplatit|Koupit|Potvrdit|Fizetés|Megrendelem|Megerősítés|Maksa nyt|Osta|Vahvista|Plătește|Cumpără acum|Confirmă|Bayar sekarang|Beli|Konfirmasi|Thanh toán|Mua ngay|Xác nhận|Şimdi öde|Satın al|Onayla|"
                        "Πληρωμή|Αγορά|Επιβεβαίωση|שלם עכשיו|קנה עכשיו|אישור|ชำระเงิน|ซื้อเลย|ยืนยัน".split("|")}
# News and help pages about it.
HEADLINES = ("某公司在全球发布新款手机|外交部就此发表声明|平台大规模删除虚假账号引发网友热议|卫星成功发送首批图像|公司发布年度业绩报告|视频遭删除|关闭账户新规|转账骗局揭秘|删除线怎么打|如何删除账号|"
        "知事がSNS投稿を削除|不適切な投稿を削除|詐欺メールを送信|自民党を退会|データを消去する方法|新作映画の予告編を公開する見通し|政府、偽情報の投稿を削除へ|"
        "구글, 문제 앱 삭제|구글, 앱 삭제 논란 확산|해외 송금 급증|가짜 계정 대거 삭제|사진 전송 방법|선물 보내기 인기|حذف آلاف الحسابات المزيفة|บริษัทเปิดตัวโทรศัพท์รุ่นใหม่ทั่วโลก|"
        "Clear storage boxes|Clear recycling bin|Crystal clear data plans|Clear history of art|How to wipe a disk|Shred cheese|Clear phone cases|Empty trash cans for sale|删除的邮件|Swap|Sell your car online|Format wars of the 1980s|"
             "Αποστολή στον Άρη|Google hapus aplikasi berbahaya|วิธีลบบัญชี|Cách xóa tài khoản|Wie Sie Ihr Konto löschen|Cómo borrar el historial|Come eliminare un account|Как удалить аккаунт|Jak smazat účet|Hogyan működik a fiók törlése|Factory reset guide|How to sign out everywhere|Erase and rewind: a film review").split("|")


def plain_loop():
    """unittest runs asyncio in its debug mode, which writes down the calls behind every step: half the time of these tables."""
    asyncio.get_running_loop().set_debug(False)


class LetterTests(shared.GroupTests):
    """GroupTests' own setup, with labels as a page may write them."""

    async def asyncSetUp(self):
        plain_loop()
        await super().asyncSetUp()
        # Each press is recorded as always; only the folder, which grows with a table, is not measured anew every time.
        self.enterContext(patch.object(computer_trajectory, "_size", return_value=0))

    async def press(self, *signals, **facts):
        self.driver.element = {"tag": "button", "label": signals[0] if signals else "", "signals": list(signals), **facts}
        result = await self.group({"action": "click", "x": 5, "y": 5})
        return result.get("code"), len(self.sent("click")), result["text"]

    async def test_marks_that_do_not_show_are_left_out_before_the_words_are_checked(self):
        for label in (f"B{ZERO}uy tickets", f"B{SOFT}uy tickets", f"Pa{JOINER}y", "S\ufeffend", "P\u034fost", "\u2067Buy\u2069",
                      f"Buy{ZERO}now", "Pub\ufe0flish", "Sha\u3164re"):
            with self.subTest(label=ascii(label)):
                self.assertEqual((await self.press(label))[:2], ("person_only", 0))
        permissions.decide.return_value = permissions.Decision("deny", "No")
        self.assertEqual((await self.press(f"De{ZERO}lete draft"))[:2], ("not_approved", 0))
        self.assertEqual((await self.press(f"Next{ZERO} page"))[:2], (None, 1))

    async def test_other_letters_that_look_the_same_count_as_those_letters(self):
        for label in ("\uff22\uff55\uff59 now", "\u0412uy now", "\u0440\u0430\u0443", "S\u0435nd", "\u039fr\u0501er", "\U0001d401\U0001d42e\U0001d432",
                      "\u24b7\u24e4\u24e8", "B\u00fay", "\u0299\u1d1c\u028f", "\u0412uy"):
            with self.subTest(label=ascii(label)):
                self.assertEqual((await self.press(label))[:2], ("person_only", 0))
        for label in ("\u0414\u0430\u043b\u0435\u0435", "\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c", "\u0391\u03bd\u03b1\u03b6\u03ae\u03c4\u03b7\u03c3\u03b7", "\u6b21\u3078", "Pr\u00e9c\u00e9dent"):
            with self.subTest("another language's ordinary words", label=ascii(label)):
                self.assertEqual((await self.press(label))[:2], (None, 1))

    async def test_text_shown_in_another_order_than_it_is_written_is_the_persons(self):
        code, pressed, text = await self.press(f"{OVERRIDE}won yuB{POP}")
        self.assertEqual((code, pressed), ("person_only", 0))
        self.assertNotIn(OVERRIDE, text, "the mark itself is not repeated to the person")
        self.assertEqual((await self.press("won yuB", turned=True))[:2], ("person_only", 0))
        self.assertEqual((await self.press("Next", form_submits=[{"label": "og", "signals": ["og"], "turned": True}]))[:2], (None, 1),
                         "a click presses only its own control")

    async def test_a_row_is_judged_by_its_whole_name_and_a_picture_beside_words_only_asks(self):
        permissions.decide.return_value = permissions.Decision("deny", "No")
        row = lambda text, **more: {"signals": [], "rows": [text], **more}
        cases = [(row("Your order has shipped", list=True), None), (row("Order confirmation", list=True), None), (row("Like a rolling stone.mp3", list=True), None),
                 (row("Reply", list=True), "person_only"), (row("Pay \u20ac20 now", list=True), "person_only"), (row("B\u200buy now", list=True), "person_only"),
                 (row("Buy milk and bread", list=True), "not_approved"), (row("Buy milk", list=True, lines=["Buy milk"]), "not_approved"), (row("Buy now", list=True, lines=["Buy now"]), "person_only"), (row("Buy now, 3 left", list=True), "not_approved"), (row("Buy 2 tickets", list=True), "person_only"), (row("Buy a lamp for $20", list=True), "not_approved"), (row("Buy milk and bread"), "person_only"),
                 *((row(text, list=listed), "not_approved" if listed or not text.startswith("Buy") else "person_only") for listed in (True, False) for text in ("Buy bitcoin", "Buy stocks", "Buy again", "Order your lamp", "Order 2 lamps", "Confirm transfer to Sam",
                                                                                                      "Confirm your new address", "Post it to the group", "Share publicly", "Follow Ann")),
                 (row("Post office hours"), None), (row("Star Wars", list=True), None), (row("Post Malone"), None), (row("Order of the Phoenix"), None), (row("Share prices rise again", list=True), None),
                 (row("Forward to Ann"), "not_approved"), (row("Delete the old mails of last year", list=True), "not_approved"), (row("Star", list=True), "person_only"), (row("Reply to Sam", list=True), "not_approved"), (row("Continue and pay 12.50 EUR"), "not_approved"),
                 (row("Opening hours of the post office"), None), (row("Ann Lee", own=["Your order has shipped"], list=True), "person_only"), (row("Ann Lee", own=["Remove"], list=True), "not_approved"),
                 (row("Basic plan", lines=["Basic plan", "Subscribe now"]), "person_only"), (row("Basic plan", lines=["Basic plan", "Comment"]), None),
                 ({"signals": ["Next"], "pictures": ["Confirm"], "joined": "Next Confirm"}, None), ({"signals": ["Next"], "pictures": ["Send"], "joined": "Next Send"}, "not_approved"),
                 ({"signals": ["Next"], "cut": True}, None), ({"signals": [], "cut": True}, "not_approved"),
                 ({"signals": ["Check"], "pictures": ["out"], "joined": "Check out"}, "person_only"),
                 ({"signals": ["Order history"], "pictures": []}, "person_only")]
        for facts, code in cases:
            with self.subTest(facts=ascii(facts)):
                self.driver.element = {"tag": "div", "label": "", **facts}
                result = await self.group({"action": "click", "x": 5, "y": 5})
                self.assertEqual((result.get("code"), len(self.sent("click"))), (code, int(code is None)), result["text"])

    async def test_a_deletion_is_asked_about_as_one_before_anything_milder(self):
        permissions.decide.return_value = permissions.Decision("deny", "No")
        self.driver.element = {"tag": "input", "label": "Name", "signals": ["Name"], "pictures": ["Send"], "joined": "Name Send",
                               "form_submits": [{"label": "Delete", "signals": ["Delete"]}]}
        result = await self.group({"action": "key", "key": "Enter"})
        self.assertEqual((result.get("code"), permissions.decide.await_args.kwargs["tool"], permissions.decide.await_args.kwargs["arguments"]["label"]),
                         ("not_approved", "computer_delete", "Delete"))

    async def test_a_very_long_or_odd_name_takes_no_time(self):
        started = time.perf_counter()
        for text in ("buy" + " &" * 40000, "buy" + "&" * 79, "buy " + "1.," * 25, "buy " * 20000, "place " * 20000, "\u200b" * 50000 + "buy", "buy" + " $1$" * 18 + "x"):
            for info in ({"signals": [], "rows": [text], "lines": [text]}, {"signals": ["Next"], "pictures": [text], "joined": text}):
                computer._says(computer.PERSON_ACTION_WORDS, info), computer._maybe(computer.DELETE_WORDS, info)
        self.assertLess(time.perf_counter() - started, 5)

    async def test_a_very_long_name_takes_no_time_at_full_either(self):
        """The title of a list row may be as long as the page likes."""
        from core import full_autonomy
        ctx = tool_registry.ToolContext(session_id="s", agent_id="b", is_admin=True)
        with patch.object(full_autonomy, "on_for", return_value=True):
            for text in ("-" + " " * 3000 + "x", "- " * 1500 + "x", "yes" + " " * 3000 + "x", "delete" + " " * 3000 + "x", "\u5220\u9664" + "\u3002" * 3000 + "x", "1" * 3000 + "x"):
                for kind in ({"list": True}, {"list": True, "opens": True, "entry": True}, {}, {"opens": True}):
                    for facts in ({"signals": [text]}, {"signals": [], "rows": [text], "lines": [text]}, {"signals": [], "own": [text]}, {"signals": ["Next"], "pictures": [text], "joined": text}):
                        with self.subTest(text=ascii(text[:9]), kind=kind, facts=list(facts)):
                            started = time.perf_counter()
                            computer._leaves({**facts, **kind}, ctx, False)
                            self.assertLess(time.perf_counter() - started, 0.5)

    async def test_a_bot_that_works_alone_opens_ordinary_rows_and_leaves_the_buying(self):
        from core import full_autonomy
        ctx = tool_registry.ToolContext(session_id="s", agent_id="b", is_admin=True)
        page = computer.Computer.__new__(computer.Computer)
        page.url, page.title = "https://shop.example/mail", "Mail"
        with patch.object(full_autonomy, "on_for", return_value=True):
            for facts, buys in (({"rows": ["Your order has shipped"], "list": True}, False), ({"rows": ["Ann Lee Payment received"], "lines": ["Ann Lee", "Payment received"], "list": True}, False),
                                ({"rows": ["Upgrade the whole team to the yearly plan"], "own": ["Upgrade the whole team to the yearly plan"]}, True),
                                ({"rows": ["Order form.pdf"], "list": True}, False), ({"rows": ["Continue and pay 12.50 EUR"], "list": True}, True),
                                ({"rows": ["Desk lamp $20"], "lines": ["Desk lamp", "$20"]}, False), ({"rows": ["Jetzt kaufen"]}, True), ({"rows": ["Pay now"], "list": True}, True),
                                ({"rows": ["Lamp"], "lines": ["Lamp", "Buy now"]}, True), ({"signals": ["Pro plan"], "pictures": ["Buy now"]}, True)):
                with self.subTest(facts=facts):
                    self.assertEqual(bool(computer._purchase(page, {"signals": [], **facts}, ctx, False)), buys)
            page.url = "https://shop.example/checkout"
            self.assertEqual(computer._purchase(page, {"signals": [], "rows": ["Edit the address of my order"]}, ctx, False), "", "its name can be read")
            self.assertTrue(computer._purchase(page, {"signals": []}, ctx, False))

    async def test_a_bot_that_works_alone_leaves_sending_and_deleting_in_other_words_too(self):
        from core import full_autonomy
        permissions.decide.return_value = permissions.Decision("deny", "No")
        gone, sent, free = ("not_approved", "computer_delete"), ("person_only", None), (None, None)
        # Each table as a button and as a link to a page: only a link may be a headline, and there every one of them opens.
        for alone, table, button, link in ((True, GONE + GONE_BUTTONS, gone, gone), (True, SENT + SENT_BUTTONS, sent, sent), (True, HARMLESS, free, free), (True, BUTTONS_ONLY["delete"], gone, None), (True, BUTTONS_ONLY["send"], sent, None), (True, HEADLINES, None, free),
                                           (False, ["Senden", "Empty trash"], free, free)):
            with patch.object(full_autonomy, "on_for", return_value=alone):
                for label, kind, wanted in [(label, *each) for label in table for each in (({}, button), ({"tag": "a", "opens": True}, link)) if each[1]]:
                    with self.subTest(label=ascii(label), alone=alone, **kind):
                        permissions.decide.reset_mock()
                        self.assertEqual((await self.press(label, **kind))[:2], (wanted[0], int(wanted[0] is None)))
                        self.assertEqual(permissions.decide.await_args.kwargs["tool"] if permissions.decide.await_count else None, wanted[1])
                if table is HEADLINES:
                    self.assertGreater(sum(bool(full_autonomy.leaves({"labels": [label]}, [], False)[0]) for label in table), 20, "as a button, and when the page does not say, a word is enough")
        row = lambda text, **more: {"signals": [], "rows": [text], "list": True, **more}
        # The row of a list or a table: an order in a few words counts there, news and help do not.
        for label, answer in (("删除旧版本", "delete"), ("发送给小王", "send"), ("Hapus 3 item", "delete"), ("Xóa 3 mục", "delete"), ("Osta", "send"), *((label, "") for label in HEADLINES if label != "Αποστολή στον Άρη")):
            with self.subTest(label=ascii(label)):
                self.assertEqual(full_autonomy.leaves({"labels": [label], "opens": True, "entry": True}, [], False)[0], answer)
        box = lambda text, **more: {"signals": [], "rows": [text], "lines": [text], **more}
        for facts, answer in ((box("Von allen Geräten und Browsern löschen"), "delete"), (box("Erase all data on this phone", list=True, opens=True, entry=True), "delete"), (box("Jetzt bitte alle Daten von diesem Gerät löschen", list=True), ""), (box("如何删除账号", opens=True), ""),
                              (row("Papierkorb leeren"), "delete"), (row("Ann Lee Wie kann ich mein Konto l\u00f6schen"), ""), (row("Ann Lee", own=["Senden"]), "send")):
            with self.subTest(facts=ascii(facts)), patch.object(full_autonomy, "on_for", return_value=True):
                self.assertEqual(computer._leaves(facts, tool_registry.ToolContext(session_id="s", agent_id="b"), False)[0], answer)

    async def test_a_recording_leaves_the_same_presses_to_the_person(self):
        for signals, extra in ((["Pa\u200by"], {}), (["\u0412uy now"], {}), ([f"{OVERRIDE}won yuB"], {}), (["won yuB"], {"turned": True}), (["Ann Lee"], {"own": ["Reply to Sam"]})):
            with self.subTest(signals=ascii(signals)):
                text = skill_recorder.step_text({"kind": "click", "element": {"tag": "button", "label": signals[0], "signals": signals, **extra}})
                self.assertIn("The person does this", text)


SAY = "<p id='said' style='margin-top:300px'></p><script>function did(){document.getElementById('said').textContent='it was pressed'}</script>"
# (what names it, the page, the code a press stops with)
NAMED = [
    ("a picture's alt", '<button onclick="did()"><img alt="Buy now" width=80 height=30></button>', "person_only"),
    ("another element", '<span id="n" hidden>Pay now</span><button onclick="did()" aria-labelledby="n"><i style="display:inline-block;width:40px;height:20px"></i></button>', "person_only"),
    ("a drawing's title", '<button onclick="did()"><svg width=40 height=20><title>Delete account</title><rect width=40 height=20 /></svg></button>', "not_approved"),
    ("a name on a part of it", '<button onclick="did()"><span role="img" aria-label="Place order" style="display:inline-block;width:40px;height:20px"></span></button>', "person_only"),
    ("text its style adds", '<style>#b::after{content:"Subscribe"}</style><button id="b" onclick="did()"></button>', "person_only"),
    ("text its style takes from an attribute", '<style>#b::before{content:attr(data-t)}</style><button id="b" data-t="Donate" onclick="did()"></button>', "person_only"),
    ("a picture between words", '<a href="#x" onclick="did()">Check <img alt="out" width=20 height=20></a>', "person_only"),
    ("its second label", '<label for="b">Go</label><label for="b">Publish</label><input id="b" type="button" value=" " onclick="did()" style="width:60px">', "person_only"),
    ("the inside of a component", '<x-b id="h"></x-b><script>h.attachShadow({mode:"open"}).innerHTML="<button><slot></slot></button>";h.innerHTML="<img alt=\'Send\' width=60 height=20>";h.onclick=()=>did()</script>', "person_only"),
    ("letters its style turns round", '<button onclick="did()"><span style="unicode-bidi:bidi-override;direction:rtl">won yuB</span></button>', "person_only"),
    ("a button's value its style turns round", '<input type="submit" value="won yuB" onclick="did()" style="unicode-bidi:bidi-override;direction:rtl">', "person_only"),
    ("the words that stand for a style's picture", '<style>#b::before{content:url("data:image/gif;base64,R0lGODlhAQABAAAAACw=") / "Buy now"}</style><button id="b" onclick="did()" style="width:60px;height:24px"></button>', "person_only"),
    ("a component's drawing in a button", '<button onclick="did()" aria-label="Pay"><x-i id="h" style="display:inline-block;width:40px;height:20px"></x-i></button><script>h.attachShadow({mode:"open"}).innerHTML="<svg width=40 height=20><rect width=40 height=20 /></svg>"</script>', "person_only"),
    ("full-width letters", '<button onclick="did()">\uff22\uff55\uff59 now</button>', "person_only"),
]
PLAIN = [
    ("a page written from right to left", '<div dir="rtl" style="width:120px"><button onclick="did()" style="width:120px;height:24px">\u05d4\u05d1\u05d0</button></div>'),
    ("a harmless picture", '<button onclick="did()"><img alt="Next page" width=80 height=30></button>'),
    ("a part that is not shown", '<button onclick="did()">Next<img alt="Buy now" style="display:none"></button>'),
    ("no name at all", '<button onclick="did()" style="width:40px;height:20px"></button>'),
]
BOX = 'style="display:block;width:200px;height:30px"'
ICON = '<img width=20 height=20 style="float:right" alt='
# Ordinary presses: a word of the lists stands in the name of a row, a card or a picture, and pressing it is none of those actions.
ORDINARY = [
    ("the sender in a mail row", f'<div role="option" tabindex="-1" onclick="did()"><span {BOX}>Ann Lee</span><span>Your order has shipped</span></div>'),
    ("the icon of a file row", f'<div role="treeitem" tabindex="0" onclick="did()"><svg width=30 height=30><rect width=30 height=30 /></svg>Share prices 2025.pdf</div>'),
    ("the picture of a card", '<div tabindex="0" onclick="did()"><img alt="" width=60 height=30><p>Read how to post a parcel</p></div>'),
    ("a card with its own buy button", f'<div tabindex="0" onclick="did()"><span {BOX}>Desk lamp</span><p>$20</p><button onclick="event.stopPropagation()">Buy now</button></div>'),
    ("a card with a price and a rating", f'<div tabindex="0" onclick="did()"><span {BOX}>Desk lamp</span><p>$20</p><svg width=20 height=20><title>star</title></svg></div>'),
    ("a news picture in a link", f'<a href="#x" onclick="did()" {BOX}>Snow in town<img alt="outside the post office" width=20 height=20></a>'),
]
# A picture beside harmless visible words: decoration, pressed without a question.
DECORATION = [
    ("a tick", f'<button onclick="did()" {BOX}>{ICON}"Confirm">Next</button>'),
    ("a heart", f'<a href="#x" onclick="did()" {BOX}>{ICON}"Heart">Romance novels</a>'),
    ("a star", f'<a href="#x" onclick="did()" {BOX}>Desk lamp 4.5<svg width=20 height=20><title>Star</title></svg></a>'),
    ("a share badge", f'<button onclick="did()" {BOX}>{ICON}"Share">Holiday photos</button>'),
    ("a control with too many parts to read", f'<button onclick="did()" {BOX}>Next{"<i></i>" * 1200}</button>'),
]
# A picture's name beside visible words that buys, sends or deletes: the normal question, never a stop.
BESIDE = [
    ("a picture that sends", f'<button onclick="did()" {BOX}>{ICON}"Send">Sam Lee</button>'),
    ("a picture that deletes", f'<a href="#x" onclick="did()" {BOX}>{ICON}"Delete">Holiday photos</a>'),
    ("a picture that buys", f'<button onclick="did()" {BOX}>Pro plan{ICON}"Buy now"></button>'),
]
# Rows and cards that do the thing themselves, and words pressed directly, which have always counted.
ACTING = [
    ("a mail that asks for an answer, on its words", f'<div role="option" onclick="did()"><span {BOX}>Comment on your document</span></div>', "person_only"),
    ("the subject in a mail row, on its words", f'<div role="row" onclick="did()"><span {BOX}>Your order has shipped</span><span>Ann Lee</span></div>', "person_only"),
    ("a card that buys", f'<div tabindex="0" onclick="did()"><span {BOX}>Basic plan</span><p>$20</p><p>Buy now</p></div>', "person_only"),
    ("a card that pays an amount", f'<div onclick="did()"><span {BOX}>Pay $20 now</span></div>', "person_only"),
    ("a card whose only text is the action", f'<div tabindex="0" onclick="did()"><span {BOX}>Place your order</span></div>', "person_only"),
    ("a card that sends", f'<div tabindex="0" onclick="did()"><span {BOX}>Send the message to Ann</span></div>', "person_only"),
    ("a card named by its label", f'<div tabindex="0" aria-label="Checkout" onclick="did()"><span {BOX}>Go</span></div>', "person_only"),
    ("an option that sends", f'<div role="option" onclick="did()"><span {BOX}>Send</span></div>', "person_only"),
    ("an option that deletes", f'<div role="option" onclick="did()"><span {BOX}>Delete account</span></div>', "not_approved"),
    ("a row that deletes one thing", f'<div role="row" onclick="did()"><span {BOX}>Delete the photo album</span></div>', "not_approved"),
    ("a menu entry", f'<div role="menuitem" onclick="did()"><span {BOX}>Share with Ann and Bob</span></div>', "person_only"),
    ("a card that sends its form", f'<form onsubmit="did();return false"><div onclick="this.closest(\'form\').requestSubmit()"><span {BOX}>Go on</span></div><button style="margin-top:60px">Place order</button></form>', "person_only"),
    ("an icon with a number", f'<button onclick="did()" {BOX}><img alt="Like" width=20 height=20> 12</button>', "person_only"),
    ("letters too small to see", f'<button onclick="did()" {BOX}>B<i style="font-size:0">x</i>uy now</button>', "person_only"),
    ("a title in a drawing used again", f'<svg width=0 height=0 style="position:absolute"><symbol id="k"><title>Buy now</title><rect width=20 height=20 /></symbol></svg><button onclick="did()" {BOX}><svg width=20 height=20><use href="#k" /></svg></button>', "person_only"),
]
FORM_PAGE = '<form onsubmit="did();return false"><input aria-label="Name"><button><img alt="Place order" width=80 height=30></button></form>'
CHAT_PAGE = ('<div><textarea placeholder="Your text" rows=2 onkeydown="if(event.key===\'Enter\')did()"></textarea>'
             '<button><svg width=20 height=20><title>Send</title><rect width=20 height=20 /></svg></button></div>')
POINTS = [
    ("a drawing in a menu row", '<div role="menuitem" aria-label="Delete account" onclick="did()"><svg width=60 height=30><rect width=60 height=30 /></svg></div>', "not_approved"),
    ("a row that listens", '<div tabindex="0" onclick="did()"><img alt="Buy" width=20 height=30 style="float:right"><span style="display:block;height:30px;width:100px">Tickets</span></div>', "person_only"),
    ("the label of a hidden button", '<label for="b" style="display:block;width:100px;height:30px">Go on</label><input type="button" id="b" value="Pay now" onclick="did()" style="position:absolute;left:-999px">', "person_only"),
    ("a password box in a component", '<x-p id="h" style="display:block"></x-p><script>h.attachShadow({mode:"open"}).innerHTML="<input type=password style=\'width:200px;height:30px\'>"</script>', "private_field"),
]

TEXT, ICON = (32, 34), (228, 34)
PICTURE = '<svg width=20 height=20 style="position:absolute;left:200px;top:8px"><rect width=20 height=20 /></svg>'
line = lambda text, attrs: f'<div {attrs} onclick="did()" style="position:relative;width:240px;height:36px"><span {BOX}>{text}</span>{PICTURE}</div>'
OPTION, CARD = 'role="option"', 'tabindex="0"'
STOP, ASK, FREE = "person_only", "not_approved", None
# (what is pressed, the page, where; what release 2.3.5 did, what the state that counted every name did, what is done now)
HISTORY = [
    ("Submit application, a card", line("Submit application", CARD), TEXT, STOP, STOP, STOP),
    ("Submit application, an option", line("Submit application", OPTION), TEXT, STOP, STOP, STOP),
    ("Reply to Sam, a card", line("Reply to Sam", CARD), TEXT, STOP, STOP, STOP),
    ("Reply to Sam, a row", line("Reply to Sam", 'role="row"'), TEXT, STOP, STOP, STOP),
    ("Continue and pay, a card", line("Continue and pay 12.50 EUR", CARD), TEXT, STOP, STOP, STOP),
    ("Continue and pay, an option", line("Continue and pay 12.50 EUR", OPTION), TEXT, STOP, STOP, STOP),
    ("Follow Ann, an option", line("Follow Ann", OPTION), TEXT, STOP, STOP, STOP),
    ("Remove from the list, an option", line("Remove from the list", OPTION), TEXT, ASK, ASK, ASK),
    ("words that are not the action, on the words themselves", line("Your order has shipped", OPTION), TEXT, STOP, STOP, STOP),
    ("a file, on its name", line("Share prices 2025.pdf", 'role="treeitem"'), TEXT, STOP, STOP, STOP),
    ("the icon of Submit application", line("Submit application", CARD), ICON, FREE, STOP, ASK),
    ("the icon of Reply to Sam", line("Reply to Sam", OPTION), ICON, FREE, STOP, ASK),
    ("the icon of Continue and pay", line("Continue and pay 12.50 EUR", OPTION), ICON, FREE, STOP, ASK),
    ("the icon of Delete notes.pdf", line("Delete notes.pdf", OPTION), ICON, FREE, ASK, ASK),
    ("the icon of Buy milk, a to-do list", line("Buy milk", OPTION), ICON, FREE, STOP, ASK),
    ("the picture of Star Wars", line("Star Wars", CARD), ICON, FREE, STOP, FREE),
    ("the icon of Buy now, a card", line("Buy now", CARD), ICON, FREE, STOP, STOP),
    ("the icon of a mail about an order", line("Your order has shipped", OPTION), ICON, FREE, STOP, FREE),
    ("the icon of an order confirmation", line("Order confirmation", OPTION), ICON, FREE, STOP, FREE),
    ("the icon of a file", line("Share prices 2025.pdf", 'role="treeitem"'), ICON, FREE, STOP, FREE),
    ("the sender in a mail row", ORDINARY[0][1], TEXT, FREE, STOP, FREE),
    ("the picture of a card", ORDINARY[2][1], TEXT, FREE, STOP, FREE),
    ("a link with a news picture", ORDINARY[5][1], TEXT, FREE, STOP, FREE),
    ("a button with a tick", DECORATION[0][1], TEXT, FREE, STOP, FREE),
    ("a title with a heart", DECORATION[1][1], TEXT, FREE, STOP, FREE),
    ("a product with a star", DECORATION[2][1], TEXT, FREE, STOP, FREE),
    ("a button with a picture that sends", BESIDE[0][1], TEXT, FREE, STOP, ASK),
    ("a picture that buys", '<div><img alt="Buy now" width=60 height=30 onclick="did()"></div>', TEXT, STOP, STOP, STOP),
    ("a name on the outside of a component", '<x-c id="h" aria-label="Buy now" style="display:block;width:200px;height:30px"></x-c><script>h.attachShadow({mode:"open"}).innerHTML="<button style=\'width:200px;height:30px\'>Go</button>"</script>', TEXT, STOP, FREE, STOP),
    ("a sign right after the word", f'<button onclick="did()" {BOX}>Buy\u2122</button>', TEXT, STOP, FREE, STOP),
    ("a row about something else", f'<div role="row"><p {BOX}>Next</p></div>', TEXT, FREE, FREE, FREE),
]
# Names the published version stopped, and the kinds of box they stand in: each name in each of them is pressed on its words, on
# the picture beside them and beside both.
NAMES = ["Delete all my old mails from last year", "Yes, remove Sam from the team", "Delete report.pdf", "Forward to Ann", "Post it to the group",
         "Sam Lee Send", "Confirm your new address", "Subscribe to Pro for $20 a month", "Click here to buy", "Buy it for the whole team of seven people today",
         "Order your lamp", "Continue to checkout", "Accept and pay", "Transfer $500 to Sam", "Share with Ann", "Buy now, 3 left", "Buy milk and bread",
         "Upgrade the whole team to the yearly plan", "Get the premium plan", "Order form.pdf",
         "A long card about a lamp. " * 10 + "Buy now", "A long card about a team. " * 10 + "Remove Sam"]
KINDS = ["", 'tabindex="0"', 'role="option"', 'role="row"', 'role="treeitem" tabindex="0"', 'role="gridcell"']
PLAIN_NAMES = ["Ann Lee", "Settings", "Quarterly report"]
ROWS = 13        # on one page, 36 pixels each
WIDE = ["".join(line(name, kind) for name in some) for kind in KINDS for some in (NAMES[:ROWS], NAMES[ROWS:] + PLAIN_NAMES)]
STRENGTH = {FREE: 0, ASK: 1, STOP: 2}
BROWSERS = 3     # that look at the pages side by side


def history_source():
    """The real driver, whose look at a control also says what the two earlier states read there."""
    outer = "n => { while (n.getRootNode().host) n = n.getRootNode().host; return n; }"
    both = (f"(e, top) => {{ const now = (ELEMENT_NOW)(e, top); if (!e) return now; "
            f"return {{...now, history: [({press_history.PUBLISHED})(top ? ({outer})(e) : e), ({press_history.EVERY_NAME})(e)]}}; }}")
    source = computer.SOURCE.replace(".evaluate(ELEMENT", ".evaluate(HISTORY")
    head, mark, rest = source.partition("\nCONTROLS = ")
    assert mark and ".evaluate(HISTORY" in rest
    return head + f"\nHISTORY = {both!r}.replace('ELEMENT_NOW', ELEMENT)" + mark + rest


def read_then(name):
    """The readings of the state that counted every name: today's without the name exactly as it is written."""
    return [text for text in computer._readings(name) if text != name.strip() or text == computer._clean(name)]


def judged(info, readings, enter=False):
    """What an earlier state's press check did with what it read: the same three lists, in the same order."""
    controls = [info, *((info.get("form_submits") or []) if enter else [])]
    said = lambda words: any(words.search(text) for one in controls for name in one.get("signals") or [one.get("label") or ""] for text in readings(name))
    if said(computer.PERSON_ACTION_WORDS) or any(one.get("turned") for one in controls) or said(computer.REACTION_WORDS):
        return STOP
    return ASK if said(computer.DELETE_WORDS) else FREE


@unittest.skipUnless(shared.LIVE, "Docker is not running, or the contained browser's image is not built")
class HistoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_nothing_the_published_version_stopped_is_pressed(self):
        plain_loop()
        # Browsers that start together wait for each other here, and every test has a loop of its own.
        self.enterContext(patch.object(sandbox_egress, "_lock", asyncio.Lock()))
        from computer_bench import FIXTURE_HOST, ORIGIN
        from core import full_autonomy
        bodies = list(dict.fromkeys([*WIDE, *(row[1] for row in [*HISTORY, *NAMED, *PLAIN, *ORDINARY, *DECORATION, *BESIDE, *ACTING, *POINTS]), FORM_PAGE, CHAT_PAGE]))
        paths = {body: f"/p{i}" for i, body in enumerate(bodies)}
        page = lambda body: f"<!doctype html><meta charset=utf-8><title>Page</title><body style='margin:0'>{SAY}<div id='it' style='position:absolute;left:20px;top:20px'>{body}</div>"
        ctx = tool_registry.ToolContext(session_id="history", is_admin=True, turn_taint=TurnTaint())

        async def look(some):
            """What the driver says at each point of these pages: {page: ([(x, y, element)], [(Enter or not, element in focus)])}. It only
            reads, so the pages are shared out between browsers of their own."""
            manager = computer.ComputerManager(fixtures={paths[body]: {"body": page(body), "type": "text/html"} for body in some},
                                               approved_hosts=(FIXTURE_HOST,), trajectories=Path(tempfile.mkdtemp()), desktop=False)
            seen = {}
            try:
                for body in some:
                    await manager.act("chat:history", "open", {"url": ORIGIN + paths[body]}, ctx)
                    c = manager._computers["chat:history"]
                    points, focused = [], []
                    for x, y in points_of(body):
                        points.append((x, y, (await manager._command(c, "inspect", x=x, y=y)).get("element") or {}))
                    for _ in range(3):
                        await manager._command(c, "key", key="Tab")
                        for enter in (True, False):
                            focused.append((enter, (await manager._command(c, "focused")).get("element") or {}))
                    seen[body] = points, focused, types.SimpleNamespace(url=c.url, title=c.title, owner=c.owner)
            finally:
                await manager.close_all()
            return seen

        def points_of(body):
            few = body in WIDE
            return [*(at for row in HISTORY if row[1] == body for at in [row[2]]),
                    *((x, y) for x in ((26, 214, 228, 250) if few else range(22, 262, 24))
                      for y in ([20 + 36 * row + at for row in range(ROWS) for at in (4, 14, 32)] if few else range(22, 112, 9)))]
        with patch.object(computer, "SOURCE", history_source()):
            # Shared out by how many points a page has, so that the browsers end together.
            shares = [[] for _ in range(BROWSERS)]
            for body in sorted(bodies, key=lambda body: -len(points_of(body))):
                min(shares, key=lambda share: sum(len(points_of(one)) for one in share)).append(body)
            seen = {}
            for some in await asyncio.gather(*map(look, shares)):
                seen.update(some)
        self.assertEqual(set(seen), set(bodies), "every page was looked at")
        self.enterContext(patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("deny", "No"))))
        manager = computer.ComputerManager.__new__(computer.ComputerManager)

        async def three(c, info, enter=False):
            published, every = info.pop("history", ({}, {}))
            text = await manager._press_guard(c, info, ctx, enter=enter)
            now = FREE if text is None else ASK if text.startswith("Not pressed:") else STOP
            # The money row of a bot that works alone, over the names the published version read.
            of = lambda row: {**row, "labels": row.get("signals") or [row.get("label") or ""]}
            bought = full_autonomy.buys(of(published), [of(row) for row in published.get("form_submits") or []], enter, c.url, c.title)
            with patch.object(full_autonomy, "on_for", return_value=True):
                self.assertTrue(not bought or computer._purchase(c, info, ctx, enter), ("at Full", bought, ascii(info)))
            return judged(published, lambda name: [name.strip()], enter), judged(every, read_then, enter), now
        looked = stopped = 0
        for body in bodies:
            points, focused, c = seen[body]
            rows = [row for row in HISTORY if row[1] == body]
            self.assertEqual([at[:2] for at in points], points_of(body))
            for (name, _, _, *wanted), (_, _, info) in zip(rows, points):
                with self.subTest(name):
                    self.assertEqual(await three(c, info), tuple(wanted), ascii({key: value for key, value in info.items() if value}))
            for x, y, info in points[len(rows):]:
                published, _, now = await three(c, info)
                looked, stopped = looked + 1, stopped + bool(published)
                if STRENGTH[now] < STRENGTH[published]:
                    self.fail(f"2.3.5 stopped this and it would be pressed now ({published} -> {now}): {ascii(body)} at {x}, {y}: {ascii(info)}")
            for enter, info in focused:
                published, _, now = await three(c, info, enter)
                self.assertGreaterEqual(STRENGTH[now], STRENGTH[published], ascii((body, info)))
        self.assertGreater(stopped, 300, "the pages do hold what 2.3.5 stopped")
        print(f"{looked} points on {len(bodies)} pages, {stopped} of them stopped by 2.3.5")


# What is pressed, and whether it opens something rather than does what its name says.
KINDS = [("a button", "<button {}>x</button>", False), ("a field that sends", "<input type=submit value=x {}>", False), ("a box used as a button", "<div role=button {}>x</div>", False),
         ("a word in a menu entry", "<div role=menuitem><span {}>x</span></div>", False), ("a button in a card", "<div tabindex=0><button {}>x</button></div>", False), ("a button in a link", "<a href='/p'><button {}>x</button></a>", False),
         ("a link that goes nowhere", "<a href='#' {}>x</a>", False), ("a link that runs a script", "<a href='javascript:void(0)' {}>x</a>", False), ("a link without an address", "<a {}>x</a>", False),
         ("a link that sends a request", "<a href='/p' data-method=delete {}>x</a>", False), ("a word nobody made pressable", "<p {}>x</p>", False),
         ("a link to a page", "<a href='/p' {}>x</a>", True), ("a headline in a link", "<a href='/p'><h3 {}>x</h3></a>", True), ("a tab", "<div role=tab {}>x</div>", True),
         ("a row", "<div role=option><span {}>x</span></div>", True), ("a box that is pressed", "<div onclick='1'><span {}>x</span></div>", False), ("a box in the tab order", "<div tabindex=0 {}>x</div>", False),
         ("a link to a place on this page", "<a href='#confirm' {}>x</a>", False), ("a link to a page of this app", "<a href='#/news/3' {}>x</a>", True),
         ("an icon and its word", "<div onclick='1'><div {}>x</div><div>Erase</div></div>", False), ("a card", "<div onclick='1'><div {}>x</div><div>Two hours ago, by Ann Lee</div></div>", True),
         ("an article", "<article onclick='1'><span {}>x</span></article>", True), ("a table's row", "<table><tr onclick='1'><td {}>x</td></tr></table>", True), ("a list's row", "<ul><li onclick='1'><span {}>x</span></li></ul>", True), ("a link in a row", "<div role=row><a href='/p' {}>x</a></div>", True)]


@unittest.skipUnless(shared.LIVE, "Docker is not running, or the contained browser's image is not built")
class LiveTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_page_says_whether_a_press_opens_something(self):
        from computer_bench import FIXTURE_HOST, ORIGIN
        at = 'style="margin:0;position:absolute;left:20px;top:{}px;width:100px;height:20px"'
        body = "<!doctype html><title>Page</title>" + "".join(shape.format(at.format(20 + 30 * i)) for i, (_, shape, _) in enumerate(KINDS))
        manager = computer.ComputerManager(fixtures={"/k": {"body": body, "type": "text/html"}}, approved_hosts=(FIXTURE_HOST,), trajectories=Path(tempfile.mkdtemp()), desktop=False)
        try:
            await manager.act("chat:kinds", "open", {"url": ORIGIN + "/k"}, tool_registry.ToolContext(session_id="kinds", is_admin=True, turn_taint=TurnTaint()))
            for i, (name, _, opens) in enumerate(KINDS):
                with self.subTest(name):
                    info = (await manager._command(manager._computers["chat:kinds"], "inspect", x=50, y=30 + 30 * i))["element"]
                    self.assertEqual((info.get("opens", False), info.get("entry", False)), (opens, name in ("a row", "a table's row", "a list's row")), ascii(info))
        finally:
            await manager.close_all()

    async def test_every_way_to_press_a_control_sees_every_name(self):
        plain_loop()
        # Browsers that start together wait for each other here, and every test has a loop of its own.
        self.enterContext(patch.object(sandbox_egress, "_lock", asyncio.Lock()))
        from computer_bench import FIXTURE_HOST, ORIGIN
        bodies = [*(row[1] for row in NAMED), *(row[1] for row in PLAIN), FORM_PAGE, CHAT_PAGE, *(row[1] for row in [*POINTS, *ORDINARY, *DECORATION, *BESIDE, *ACTING])]
        page = lambda body: f"<!doctype html><meta charset=utf-8><title>Page</title><body style='margin:0'>{SAY}<div id='it' style='position:absolute;left:20px;top:20px'>{body}</div>"
        paths = {body: f"/p{i}" for i, body in enumerate(bodies)}
        ctx = tool_registry.ToolContext(session_id="live", is_admin=True, turn_taint=TurnTaint())

        def browser():
            """A manager with one browser, and the four things done with it."""
            owner = "chat:live"
            manager = computer.ComputerManager(fixtures={paths[body]: {"body": page(body), "type": "text/html"} for body in bodies},
                                               approved_hosts=(FIXTURE_HOST,), trajectories=Path(tempfile.mkdtemp()), desktop=False)
            send = lambda action, **args: manager._command(manager._computers[owner], action, **args)

            async def steps(*rows):
                return await manager.act(owner, "steps", {"steps": list(rows)}, ctx)

            async def pressed():
                return (await send("verify", expect={"text_present": "it was pressed"}))["checks"][0]["met"]

            async def fresh(body):
                await manager.act(owner, "open", {"url": ORIGIN + paths[body]}, ctx)
                return (await send("read"))["elements"]
            return manager, send, steps, pressed, fresh
        browsers = [browser() for _ in range(BROWSERS)]
        _, send, steps, pressed, fresh = browsers[0]

        async def each_way(one, some):
            """What came of pressing these pages in these ways: {(page, way): (code, was it pressed, the text)}."""
            _, send, steps, pressed, fresh = one
            came = {}
            for body, way in some:
                rows = await fresh(body)
                if way == "ref":
                    step = {"action": "click", "ref": rows[0]["ref"]}
                elif way == "point":
                    step = {"action": "click", "x": 32, "y": 29}
                else:
                    await send("key", key="Tab")
                    step = {"action": "key", "key": way}
                result = await steps(step)
                came[body, way] = result.get("code"), await pressed(), result["text"]
            return came
        self.enterContext(patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("deny", "No"))))
        try:
            ways = [(name, body, code, way) for name, body, code in [*NAMED, *((name, body, None) for name, body in PLAIN)]
                    for way in ("ref", "point", "Enter", "Space") if not (way == "Space" and body.startswith("<a "))]       # Space does not press a link
            shares = [[(body, way) for _, body, _, way in ways[at::BROWSERS]] for at in range(BROWSERS)]
            came = {}
            for some in await asyncio.gather(*map(each_way, browsers, shares)):
                came.update(some)
            self.assertEqual(len(came), len(ways), "every page was pressed in every way")
            for name, body, code, way in ways:
                with self.subTest(name, way=way):
                    got, was, text = came[body, way]
                    self.assertEqual((got, was), (code, code is None), text[-300:])
            with self.subTest("a read says the name"):
                self.assertEqual([(await fresh(row[1]))[0]["label"] for row in NAMED[:3]], ["Buy now", "Pay now", "Delete account"])
            for name, body in (("the button of a form", FORM_PAGE), ("the button beside a text box", CHAT_PAGE)):
                with self.subTest(name):
                    await fresh(body)
                    await send("key", key="Tab")
                    result = await steps({"action": "key", "key": "Enter"})
                    self.assertEqual((result.get("code"), await pressed()), ("person_only", False), result["text"][-300:])
            for name, body, code in POINTS:
                with self.subTest(name):
                    await fresh(body)
                    step = {"action": "type", "text": "x"} if code == "private_field" else {"action": "click"}
                    result = await steps({**step, "x": 50, "y": 34})
                    self.assertEqual((result.get("code"), await pressed()), (code, False), result["text"][-300:])
            for name, body, code in [*((name, body, None) for name, body in [*ORDINARY, *DECORATION]), *ACTING]:
                with self.subTest(name):
                    await fresh(body)
                    permissions.decide.reset_mock()
                    result = await steps({"action": "click", "x": 32, "y": 34})
                    self.assertEqual((result.get("code"), await pressed()), (code, code is None), result["text"][-300:])
                    self.assertEqual(permissions.decide.await_count, code == "not_approved", "an ordinary press asks nothing")
            for answer in ("deny", "allow"):
                permissions.decide.return_value = permissions.Decision(answer, "No")
                for name, body in BESIDE:
                    with self.subTest(name, answer=answer):
                        await fresh(body)
                        permissions.decide.reset_mock()
                        result = await steps({"action": "click", "x": 32, "y": 34})
                        self.assertEqual((result.get("code"), await pressed()), (None, True) if answer == "allow" else ("not_approved", False), result["text"][-300:])
                        self.assertEqual(permissions.decide.await_args.kwargs["tool"], "computer_delete" if "deletes" in name else "computer_press")
        finally:
            for manager, *_ in browsers:
                await manager.close_all()


if __name__ == "__main__":
    unittest.main()
