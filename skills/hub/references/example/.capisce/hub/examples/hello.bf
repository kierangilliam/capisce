Hello World in Brainfuck
Open this file in Capisce Hub to see it as Python

Set cell 0 to 8; it counts the outer loop
++++++++
[
  Add 4 to cell 1 and loop 4 times more inside
  >++++
  [
    Cells 2 to 5 get 2 3 3 and 1 per pass
    >++>+++>+++>+<<<<-
  ]
  Cells 2 to 6 get 1 1 minus 1 and 2
  >+>+>->>+
  Walk back to the first empty cell
  [<]
  <-
]
Print H
>>.
Print e
>---.
Print llo
+++++++..+++.
Print space and W
>>.<-.
Print orld
<.+++.------.--------.
Print bang and newline
>>+.>++.
