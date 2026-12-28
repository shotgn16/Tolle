"""Writes a tiny GGUF model with random weights, for testing the llama.cpp core without a real download.

    python3 tests/native/make_model.py <vocabulary.gguf> <out.gguf>

The vocabulary comes from llama.cpp's models/ folder. The model writes nonsense, but every part of the
path is real: loading, tokenising, running, sampling and stopping.
"""
import sys

import numpy as np
from gguf import GGUFReader, GGUFWriter, GGUFValueType

src, out = sys.argv[1:3]
reader = GGUFReader(src)
w = GGUFWriter(out, "llama")
EMBD, HEADS, LAYERS, FF = 64, 4, 2, 128
for f in reader.fields.values():
    if not f.name.startswith("tokenizer."):
        continue
    kind = f.types[0]
    if kind == GGUFValueType.ARRAY:
        w.add_array(f.name, f.contents())
    else:
        w.add_key_value(f.name, f.contents(), kind)
vocab = len(reader.get_field("tokenizer.ggml.tokens").data)
if not reader.get_field("tokenizer.chat_template"):
    w.add_chat_template("{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n")
w.add_name("Tolle test")
w.add_context_length(1024)
w.add_embedding_length(EMBD)
w.add_block_count(LAYERS)
w.add_feed_forward_length(FF)
w.add_head_count(HEADS)
w.add_head_count_kv(HEADS)
w.add_layer_norm_rms_eps(1e-5)
w.add_vocab_size(vocab)
rng = np.random.default_rng(1)


def t(name, *shape):
    w.add_tensor(name, rng.normal(0, 0.05, shape).astype(np.float32))


t("token_embd.weight", vocab, EMBD)
t("output.weight", vocab, EMBD)
w.add_tensor("output_norm.weight", np.ones(EMBD, np.float32))
for i in range(LAYERS):
    w.add_tensor(f"blk.{i}.attn_norm.weight", np.ones(EMBD, np.float32))
    w.add_tensor(f"blk.{i}.ffn_norm.weight", np.ones(EMBD, np.float32))
    for n in ("attn_q", "attn_k", "attn_v", "attn_output"):
        t(f"blk.{i}.{n}.weight", EMBD, EMBD)
    t(f"blk.{i}.ffn_gate.weight", FF, EMBD)
    t(f"blk.{i}.ffn_up.weight", FF, EMBD)
    t(f"blk.{i}.ffn_down.weight", EMBD, FF)
w.write_header_to_file()
w.write_kv_data_to_file()
w.write_tensors_to_file()
w.close()
