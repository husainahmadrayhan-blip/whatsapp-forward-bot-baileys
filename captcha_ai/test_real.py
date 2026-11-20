"""Generate 5 test captcha images styled like the training data and run the CNN on them."""
import os, subprocess, sys, random
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_data import make_captcha, gen_expr

BASE = os.path.dirname(os.path.abspath(__file__))
TEST_DIR = os.path.join(BASE, "test_images")
os.makedirs(TEST_DIR, exist_ok=True)
random.seed(1234)

expected = []
for i in range(5):
    expr = gen_expr()
    img = make_captcha(expr)
    p = os.path.join(TEST_DIR, f"test_{i+1}.png")
    img.save(p)
    expected.append(expr)
    r = subprocess.run([sys.executable, os.path.join(BASE, "predict.py"), p], capture_output=True, text=True)
    print(f"Image {i+1}: {p}")
    print("  expected:", expr, "| CNN:", r.stdout.strip(), "|", r.stderr.strip() if r.returncode else "OK")
